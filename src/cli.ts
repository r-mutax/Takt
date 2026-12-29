#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assertApiKey, getPackageVersion, loadConfig } from './config.js';
import { AgentLoop } from './core/agent-loop.js';
import { TokenTracker } from './core/token-tracker.js';
import { GeminiLlmClient } from './llm/gemini-client.js';
import { createDefaultTools, ToolRegistry } from './tools/index.js';
import type { ConfirmHandler, LlmClient, TaktConfig } from './types.js';
import {
  formatConfirmCard,
  formatConfirmPrompt,
  formatError,
  formatPrompt,
  formatStartupBanner,
  formatToolCall,
  formatToolResult,
  formatTurnFooter,
  formatUnknownCommand,
} from './ui/renderer.js';
import { Spinner } from './ui/spinner.js';
import {
  detectTerminalCapabilities,
  type TerminalCapabilities,
} from './ui/terminal.js';

export const SLASH_COMMANDS = [
  '/help',
  '/usage',
  '/clear',
  '/exit',
  '/quit',
] as const;

const PLAIN_CAPS: TerminalCapabilities = {
  isTTY: false,
  stderrIsTTY: false,
  colorEnabled: false,
  unicodeEnabled: false,
  columns: 80,
};

/**
 * Injected I/O and factory dependencies for `runCli` (primarily for unit tests).
 */
export interface CliIo {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  isTTY?: boolean;
  stderrIsTTY?: boolean;
  columns?: number;
  confirm?: ConfirmHandler;
  createLlmClient?: (config: TaktConfig) => LlmClient;
  promptLine?: (prompt: string) => Promise<string | null>;
}

/**
 * Dependencies required by `handleSlashCommand`.
 */
export interface SlashCommandDeps {
  loop: AgentLoop;
  tracker: TokenTracker;
  write: (s: string) => void;
  caps?: TerminalCapabilities;
}

/**
 * Returns the CLI help text documenting usage, flags, environment variables, and REPL commands.
 */
export function formatHelpText(): string {
  return [
    'Takt - Minimal, token-efficient CLI coding agent',
    '',
    'Usage:',
    '  takt [options]',
    '',
    'Options:',
    '  -p, --prompt <text>       Run a single prompt in one-shot mode and exit',
    '  -m, --model <name>        Gemini model name (default: gemini-flash-latest)',
    '  --max-steps <n>           Maximum tool-calling steps per turn (default: 10)',
    '  --token-budget <n>        Session token budget limit (default: 50000)',
    '  --max-output-chars <n>    Max tool output chars before truncation (default: 8000)',
    '  -y, --yes                 Auto-approve tool confirmations',
    '  --no-color                Disable colored output',
    '  -v, --version             Show version number and exit',
    '  -h, --help                Show this help message and exit',
    '',
    'Environment Variables:',
    '  GEMINI_API_KEY            Required Gemini API key (or set in .env)',
    '  TAKT_MODEL                Default Gemini model override',
    '',
    'REPL Commands:',
    '  /help                     Show REPL commands',
    '  /usage                    Show detailed token usage and remaining budget',
    '  /clear                    Clear conversation history (retains session tokens)',
    '  /exit                     Exit the REPL (alias: /quit)',
    '',
  ].join('\n');
}

function formatReplHelp(): string {
  return [
    'REPL commands:',
    '  /help   Show available REPL commands',
    '  /usage  Show token usage and remaining budget',
    '  /clear  Clear conversation history (retains session token count)',
    '  /exit   Exit the REPL (alias: /quit)',
    '',
  ].join('\n');
}

/**
 * Readline Tab completer for REPL slash commands.
 */
export function slashCompleter(line: string): [string[], string] {
  if (!line.startsWith('/')) {
    return [[], line];
  }
  const hits = SLASH_COMMANDS.filter((cmd) => cmd.startsWith(line));
  return [hits, line];
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);

  for (let i = 1; i <= m; i++) {
    let prev = dp[0] ?? 0;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const current = dp[j] ?? 0;
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, current, dp[j - 1] ?? 0);
      }
      prev = current;
    }
  }

  return dp[n] ?? 0;
}

function findClosestSlashCommand(command: string): string | undefined {
  if (command.length < 2) {
    return undefined;
  }

  const prefixMatch = SLASH_COMMANDS.find((cmd) => cmd.startsWith(command));
  if (prefixMatch) {
    return prefixMatch;
  }

  const containedMatch = SLASH_COMMANDS.find((cmd) => command.startsWith(cmd));
  if (containedMatch) {
    return containedMatch;
  }

  let bestCommand: string | undefined;
  let bestDistance = Infinity;
  for (const cmd of SLASH_COMMANDS) {
    const distance = levenshteinDistance(command, cmd);
    if (distance <= 2 && distance < bestDistance) {
      bestDistance = distance;
      bestCommand = cmd;
    }
  }

  return bestCommand;
}

/**
 * Processes interactive REPL slash commands (`/help`, `/usage`, `/clear`, `/exit`, `/quit`)
 * and guards against unknown `/...` commands unless escaped with a leading space.
 */
export function handleSlashCommand(
  input: string,
  deps: SlashCommandDeps,
): 'handled' | 'exit' | 'not_command' {
  const trimmed = input.trim();

  if (trimmed === '/help') {
    deps.write(formatReplHelp());
    return 'handled';
  }

  if (trimmed === '/usage') {
    const last = deps.tracker.lastTurn;
    const total = deps.tracker.cumulative;
    const remaining = Math.max(0, deps.tracker.budget - total.totalTokens);
    deps.write(
      [
        'Token usage:',
        `  Last turn:  in=${last.promptTokens}, out=${last.candidatesTokens}, total=${last.totalTokens}`,
        `  Session:    in=${total.promptTokens}, out=${total.candidatesTokens}, total=${total.totalTokens} / ${deps.tracker.budget}`,
        `  Remaining:  ${remaining} tokens`,
        '',
      ].join('\n'),
    );
    return 'handled';
  }

  if (trimmed === '/clear') {
    deps.loop.clearHistory();
    deps.write('Conversation history cleared.\n');
    return 'handled';
  }

  if (trimmed === '/exit' || trimmed === '/quit') {
    return 'exit';
  }

  if (!input.startsWith(' ') && trimmed.startsWith('/')) {
    const commandToken = trimmed.split(/\s+/)[0] ?? trimmed;
    const suggestion = findClosestSlashCommand(commandToken);
    deps.write(
      formatUnknownCommand(commandToken, suggestion, deps.caps ?? PLAIN_CAPS),
    );
    return 'handled';
  }

  return 'not_command';
}

interface LineReader {
  ask: (prompt: string) => Promise<string | null>;
  close: () => void;
}

function createTerminalLineReader(completer?: readline.Completer): LineReader {
  let rl: readline.Interface | undefined;
  let isClosed = false;

  const ensureInterface = (): readline.Interface => {
    if (!rl) {
      rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        completer,
      });
      rl.on('close', () => {
        isClosed = true;
      });
    }
    return rl;
  };

  return {
    ask: (prompt: string): Promise<string | null> => {
      const iface = ensureInterface();
      if (isClosed) {
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const onClose = () => {
          resolve(null);
        };
        iface.once('close', onClose);
        iface.question(prompt, (answer) => {
          iface.off('close', onClose);
          resolve(answer);
        });
      });
    },
    close: () => {
      if (rl && !isClosed) {
        rl.close();
      }
    },
  };
}

function createConfirmHandler(
  config: TaktConfig,
  caps: TerminalCapabilities,
  askLine: (prompt: string) => Promise<string | null>,
  writeOut: (text: string) => void,
  onBeforeConfirm: () => void,
  customConfirm?: ConfirmHandler,
): ConfirmHandler {
  if (config.autoApprove) {
    return async () => true;
  }
  if (customConfirm) {
    return async (toolName: string, args: Record<string, unknown>) => {
      onBeforeConfirm();
      return customConfirm(toolName, args);
    };
  }
  return async (toolName: string, args: Record<string, unknown>) => {
    onBeforeConfirm();
    writeOut(formatConfirmCard(toolName, args, caps));
    const answer = await askLine(formatConfirmPrompt(toolName, caps));
    if (answer === null) {
      return false;
    }
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  };
}

/**
 * Executes the Takt CLI with the provided arguments and optional I/O overrides.
 * Returns a process exit code (`0` on success, `1` on configuration/runtime error).
 */
export async function runCli(argv: string[], io?: CliIo): Promise<number> {
  const writeOut =
    io?.stdout ?? ((text: string) => process.stdout.write(text));
  const writeErr =
    io?.stderr ?? ((text: string) => process.stderr.write(text));
  const env = io?.env ?? process.env;
  const isTTY = io?.isTTY ?? (io?.stdout ? false : undefined);
  const stderrIsTTY = io?.stderrIsTTY ?? (io?.stderr ? false : undefined);

  let config: TaktConfig;
  try {
    config = loadConfig(argv, env, io?.cwd ?? process.cwd());
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const errCaps = detectTerminalCapabilities({
      isTTY: stderrIsTTY,
      stderrIsTTY,
      columns: io?.columns,
      noColor: argv.includes('--no-color'),
      env,
    });
    writeErr(formatError(message, errCaps));
    return 1;
  }

  if (config.showHelp) {
    writeOut(formatHelpText());
    return 0;
  }

  if (config.showVersion) {
    writeOut(`takt ${getPackageVersion()}\n`);
    return 0;
  }

  const caps = detectTerminalCapabilities({
    isTTY,
    stderrIsTTY,
    columns: io?.columns,
    noColor: config.noColor,
    env,
  });

  const errCaps = detectTerminalCapabilities({
    isTTY: caps.stderrIsTTY,
    stderrIsTTY: caps.stderrIsTTY,
    columns: caps.columns,
    noColor: config.noColor,
    env,
  });

  try {
    assertApiKey(config);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    writeErr(
      [
        formatError(message, errCaps).trimEnd(),
        'Hint: Copy .env.example to .env and set GEMINI_API_KEY, or export GEMINI_API_KEY in your shell.',
        'ヒント: .env.example を .env にコピーして GEMINI_API_KEY を設定するか、環境変数として指定してください。',
        '',
      ].join('\n'),
    );
    return 1;
  }

  const spinner = new Spinner({
    stderrIsTTY: caps.stderrIsTTY,
    unicodeEnabled: errCaps.unicodeEnabled,
    colorEnabled: errCaps.colorEnabled,
    write: writeErr,
  });

  const lineReader = io?.promptLine
    ? undefined
    : createTerminalLineReader(slashCompleter);
  const askLine = io?.promptLine ?? lineReader!.ask;

  try {
    const llm = io?.createLlmClient
      ? io.createLlmClient(config)
      : new GeminiLlmClient({ apiKey: config.apiKey, model: config.model });

    const registry = new ToolRegistry(
      createDefaultTools(),
      config.maxOutputChars,
    );
    const tracker = new TokenTracker(config.tokenBudget);
    const confirm = createConfirmHandler(
      config,
      caps,
      askLine,
      writeOut,
      () => spinner.stop(),
      io?.confirm,
    );

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: config.workspaceRoot,
      maxSteps: config.maxSteps,
      confirm,
      callbacks: {
        onLlmStart: (step, maxSteps) => {
          spinner.start(step, maxSteps);
        },
        onLlmEnd: () => {
          spinner.stop();
        },
        onToolCall: (name, args) => {
          spinner.stop();
          writeOut(formatToolCall(name, args, caps));
        },
        onToolResult: (name, result) => {
          writeOut(formatToolResult(name, result, caps));
        },
      },
    });

    if (config.prompt !== undefined) {
      try {
        const result = await loop.runTurn(config.prompt);
        spinner.stop();
        writeOut(`${result.answer}\n`);
        writeOut(
          formatTurnFooter(
            {
              steps: result.steps,
              maxSteps: config.maxSteps,
              stopReason: result.stopReason,
              turnUsage: result.turnUsage,
              sessionTotal: result.cumulativeUsage.totalTokens,
              budget: tracker.budget,
            },
            caps,
          ),
        );
        return 0;
      } catch (error: unknown) {
        spinner.stop();
        const message = error instanceof Error ? error.message : String(error);
        writeErr(formatError(message, errCaps));
        return 1;
      }
    }

    writeOut(
      formatStartupBanner(
        {
          version: getPackageVersion(),
          model: config.model,
          workspaceRoot: config.workspaceRoot,
          tokenBudget: config.tokenBudget,
        },
        caps,
      ),
    );

    while (true) {
      const line = await askLine(formatPrompt(caps));
      if (line === null) {
        writeOut('\n');
        break;
      }

      if (line.trim() === '') {
        continue;
      }

      const slashOutcome = handleSlashCommand(line, {
        loop,
        tracker,
        write: writeOut,
        caps,
      });

      if (slashOutcome === 'exit') {
        break;
      }
      if (slashOutcome === 'handled') {
        continue;
      }

      try {
        const result = await loop.runTurn(line);
        spinner.stop();
        writeOut(`${result.answer}\n`);
        writeOut(
          formatTurnFooter(
            {
              steps: result.steps,
              maxSteps: config.maxSteps,
              stopReason: result.stopReason,
              turnUsage: result.turnUsage,
              sessionTotal: result.cumulativeUsage.totalTokens,
              budget: tracker.budget,
            },
            caps,
          ),
        );
      } catch (error: unknown) {
        spinner.stop();
        const message = error instanceof Error ? error.message : String(error);
        writeErr(formatError(message, errCaps));
      }
    }

    return 0;
  } finally {
    spinner.stop();
    lineReader?.close();
  }
}

function safeRealPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }

  const currentFile = safeRealPath(fileURLToPath(import.meta.url));
  const executedFile = safeRealPath(entryArg);

  if (process.platform === 'win32') {
    return currentFile.toLowerCase() === executedFile.toLowerCase();
  }
  return currentFile === executedFile;
}

if (isMainModule()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Fatal error: ${message}\n`);
      process.exitCode = 1;
    });
}
