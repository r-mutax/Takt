#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assertApiKey, loadConfig } from './config.js';
import { AgentLoop } from './core/agent-loop.js';
import { TokenTracker } from './core/token-tracker.js';
import { GeminiLlmClient } from './llm/gemini-client.js';
import { createDefaultTools, ToolRegistry } from './tools/index.js';
import type {
  ConfirmHandler,
  LlmClient,
  TaktConfig,
  ToolResult,
} from './types.js';

const COMPACT_ARGS_MAX_CHARS = 120;
const TOOL_OUTPUT_PREVIEW_MAX_CHARS = 120;

/**
 * Injected I/O and factory dependencies for `runCli` (primarily for unit tests).
 */
export interface CliIo {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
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
 * Processes interactive REPL slash commands (`/help`, `/usage`, `/clear`, `/exit`, `/quit`).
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

  return 'not_command';
}

function truncateInline(text: string, maxChars: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxChars) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxChars - 3)}...`;
}

function formatCompactArgs(args: Record<string, unknown>): string {
  const serialized = JSON.stringify(args) ?? '{}';
  if (serialized.length <= COMPACT_ARGS_MAX_CHARS) {
    return serialized;
  }
  return `${serialized.slice(0, COMPACT_ARGS_MAX_CHARS - 3)}...`;
}

function formatToolResultStatus(name: string, result: ToolResult): string {
  const status = result.ok ? 'ok' : 'error';
  const truncatedFlag = result.truncated ? ' (truncated)' : '';
  const preview = truncateInline(result.output, TOOL_OUTPUT_PREVIEW_MAX_CHARS);
  if (preview.length === 0) {
    return `[tool] ${name} -> ${status}${truncatedFlag}\n`;
  }
  return `[tool] ${name} -> ${status}${truncatedFlag}: ${preview}\n`;
}

interface LineReader {
  ask: (prompt: string) => Promise<string | null>;
  close: () => void;
}

function createTerminalLineReader(): LineReader {
  let rl: readline.Interface | undefined;
  let isClosed = false;

  const ensureInterface = (): readline.Interface => {
    if (!rl) {
      rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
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
  askLine: (prompt: string) => Promise<string | null>,
  customConfirm?: ConfirmHandler,
): ConfirmHandler {
  if (config.autoApprove) {
    return async () => true;
  }
  if (customConfirm) {
    return customConfirm;
  }
  return async (toolName: string, args: Record<string, unknown>) => {
    const prompt = `[confirm] Run ${toolName} with ${formatCompactArgs(args)}? [y/N]: `;
    const answer = await askLine(prompt);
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

  let config: TaktConfig;
  try {
    config = loadConfig(argv, io?.env ?? process.env, io?.cwd ?? process.cwd());
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    writeErr(`Error: ${message}\n`);
    return 1;
  }

  if (config.showHelp) {
    writeOut(formatHelpText());
    return 0;
  }

  try {
    assertApiKey(config);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    writeErr(
      [
        `Error: ${message}`,
        'Hint: Copy .env.example to .env and set GEMINI_API_KEY, or export GEMINI_API_KEY in your shell.',
        'ヒント: .env.example を .env にコピーして GEMINI_API_KEY を設定するか、環境変数として指定してください。',
        '',
      ].join('\n'),
    );
    return 1;
  }

  const lineReader = io?.promptLine ? undefined : createTerminalLineReader();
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
    const confirm = createConfirmHandler(config, askLine, io?.confirm);

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: config.workspaceRoot,
      maxSteps: config.maxSteps,
      confirm,
      callbacks: {
        onToolCall: (name, args) => {
          writeOut(`[tool] ${name}(${formatCompactArgs(args)})\n`);
        },
        onToolResult: (name, result) => {
          writeOut(formatToolResultStatus(name, result));
        },
      },
    });

    if (config.prompt !== undefined) {
      try {
        const result = await loop.runTurn(config.prompt);
        writeOut(`${result.answer}\n`);
        writeOut(`[tokens: ${tracker.formatTurnSummary(result.turnUsage)}]\n`);
        return 0;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        writeErr(`Error: ${message}\n`);
        return 1;
      }
    }

    writeOut(
      `Takt CLI (model: ${config.model}, budget: ${config.tokenBudget} tokens). Type /help or /exit.\n`,
    );

    while (true) {
      const line = await askLine('takt> ');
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
      });

      if (slashOutcome === 'exit') {
        break;
      }
      if (slashOutcome === 'handled') {
        continue;
      }

      try {
        const result = await loop.runTurn(line);
        writeOut(`${result.answer}\n`);
        writeOut(`[tokens: ${tracker.formatTurnSummary(result.turnUsage)}]\n`);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        writeErr(`Error: ${message}\n`);
      }
    }

    return 0;
  } finally {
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
