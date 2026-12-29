import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatHelpText,
  handleSlashCommand,
  runCli,
  SLASH_COMMANDS,
  slashCompleter,
} from '../src/cli.js';
import { getPackageVersion } from '../src/config.js';
import { AgentLoop } from '../src/core/agent-loop.js';
import { TokenTracker } from '../src/core/token-tracker.js';
import { createDefaultTools, ToolRegistry } from '../src/tools/index.js';
import type { LlmClient, LlmGenerateParams, LlmResponse } from '../src/types.js';

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/;
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createMockLlm(responses: LlmResponse[]): {
  client: LlmClient;
  calls: LlmGenerateParams[];
} {
  const calls: LlmGenerateParams[] = [];
  let index = 0;

  const client: LlmClient = {
    async generate(params: LlmGenerateParams): Promise<LlmResponse> {
      calls.push(params);
      const next = responses[index];
      if (!next) {
        throw new Error(`Unexpected extra LLM call #${index + 1}`);
      }
      index++;
      return next;
    },
  };

  return { client, calls };
}

describe('formatHelpText', () => {
  it('documents key flags, env vars, and REPL commands', () => {
    const help = formatHelpText();

    expect(help).toContain('takt');
    expect(help).toContain('-p, --prompt');
    expect(help).toContain('-m, --model');
    expect(help).toContain('--max-steps');
    expect(help).toContain('--token-budget');
    expect(help).toContain('--max-output-chars');
    expect(help).toContain('-y, --yes');
    expect(help).toContain('--no-color');
    expect(help).toContain('-v, --version');
    expect(help).toContain('-h, --help');
    expect(help).toContain('GEMINI_API_KEY');
    expect(help).toContain('TAKT_MODEL');
    expect(help).toContain('/help');
    expect(help).toContain('/usage');
    expect(help).toContain('/clear');
    expect(help).toContain('/exit');
  });
});

describe('slashCompleter', () => {
  it('completes / prefixes from SLASH_COMMANDS and ignores non-slash lines', () => {
    expect(slashCompleter('/')).toEqual([[...SLASH_COMMANDS], '/']);
    expect(slashCompleter('/u')).toEqual([['/usage'], '/u']);
    expect(slashCompleter('/ex')).toEqual([['/exit'], '/ex']);
    expect(slashCompleter('/xyz')).toEqual([[], '/xyz']);
    expect(slashCompleter('hello')).toEqual([[], 'hello']);
    expect(slashCompleter(' /h')).toEqual([[], ' /h']);
  });
});

describe('handleSlashCommand', () => {
  function setupSlashDeps(budget = 1000) {
    const workspaceRoot = createTempDir();
    const { client } = createMockLlm([
      {
        text: 'ok',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
    ]);
    const registry = new ToolRegistry(createDefaultTools());
    const tracker = new TokenTracker(budget);
    const loop = new AgentLoop({
      llm: client,
      registry,
      tracker,
      workspaceRoot,
      maxSteps: 5,
      confirm: async () => true,
    });
    const output: string[] = [];
    const write = (s: string) => {
      output.push(s);
    };

    return { loop, tracker, write, output };
  }

  it('handles /help', () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = handleSlashCommand('/help', { loop, tracker, write });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('/help');
    expect(text).toContain('/usage');
    expect(text).toContain('/clear');
    expect(text).toContain('/exit');
  });

  it('handles /usage with detailed token usage and remaining budget', async () => {
    const { loop, tracker, write, output } = setupSlashDeps(1000);
    await loop.runTurn('hi');

    const outcome = handleSlashCommand('/usage', { loop, tracker, write });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('in=40');
    expect(text).toContain('out=10');
    expect(text).toContain('50 / 1000');
    expect(text).toContain('950');
  });

  it('handles /clear by clearing history while retaining session tokens', async () => {
    const { loop, tracker, write, output } = setupSlashDeps(1000);
    await loop.runTurn('remember this');
    expect(loop.history.length).toBeGreaterThan(0);

    const outcome = handleSlashCommand('/clear', { loop, tracker, write });

    expect(outcome).toBe('handled');
    expect(loop.history).toHaveLength(0);
    expect(tracker.cumulative.totalTokens).toBe(50);
    expect(output.join('')).toContain('cleared');
  });

  it('handles /exit and /quit', () => {
    const { loop, tracker, write } = setupSlashDeps();

    expect(handleSlashCommand('/exit', { loop, tracker, write })).toBe('exit');
    expect(handleSlashCommand('  /quit  ', { loop, tracker, write })).toBe(
      'exit',
    );
  });

  it('guards unknown /... commands with suggestion and literal-escape hint', () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = handleSlashCommand('/usag', { loop, tracker, write });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('Unknown command "/usag"');
    expect(text).toContain('Try: /usage');
    expect(text).toContain(
      '(type /help, or prefix with a space for a literal prompt)',
    );
  });

  it('handles unknown /... commands without a close match without bogus suggestions', () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = handleSlashCommand('/nonexistent', { loop, tracker, write });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('Unknown command "/nonexistent"');
    expect(text).not.toContain('Try:');
  });

  it('passes through leading-space slash inputs as not_command', () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = handleSlashCommand(' /etc/hosts', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('not_command');
    expect(output).toHaveLength(0);
  });

  it('returns not_command for normal user text', () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = handleSlashCommand('explain src/cli.ts', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('not_command');
    expect(output).toHaveLength(0);
  });
});

describe('runCli', () => {
  it('returns 0 for --help without requiring GEMINI_API_KEY', async () => {
    const cwd = createTempDir();
    let stdout = '';
    let stderr = '';

    const code = await runCli(['--help'], {
      env: {},
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
    });

    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('Usage:');
    expect(stdout).toContain('--prompt');
  });

  it('returns 0 and prints version for -v and --version without requiring GEMINI_API_KEY', async () => {
    const cwd = createTempDir();
    const expected = `takt ${getPackageVersion()}\n`;

    for (const flag of ['-v', '--version']) {
      let stdout = '';
      let stderr = '';

      const code = await runCli([flag], {
        env: {},
        cwd,
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
      });

      expect(code).toBe(0);
      expect(stderr).toBe('');
      expect(stdout).toBe(expected);
    }
  });

  it('returns 1 with a helpful .env.example hint when GEMINI_API_KEY is missing', async () => {
    const cwd = createTempDir();
    let stdout = '';
    let stderr = '';

    const code = await runCli(['-p', 'hello'], {
      env: {},
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
    });

    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('GEMINI_API_KEY');
    expect(stderr).toContain('.env.example');
  });

  it('runs one-shot mode (-p) end-to-end with mocked LlmClient and prints clean plain-text footer when piped', async () => {
    const cwd = createTempDir();
    const { client, calls } = createMockLlm([
      {
        text: 'Hello from Takt!',
        functionCalls: [],
        usage: { promptTokens: 120, candidatesTokens: 30, totalTokens: 150 },
      },
    ]);

    let stdout = '';
    let stderr = '';

    const code = await runCli(['-p', 'hello', '--token-budget', '5000'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      isTTY: false,
      stderrIsTTY: true,
      createLlmClient: () => client,
    });

    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(ANSI_ESCAPE_RE.test(stdout)).toBe(false);
    expect(stdout).toContain('Hello from Takt!');
    expect(stdout).toContain(
      '[tokens: in=120, out=30, session=150 / 5000 (3%) | steps: 1/10]',
    );
    // Spinner cleared line on stderr
    expect(stderr).toContain('Thinking... (step 1/10');
    expect(stderr.endsWith('\r\x1b[2K')).toBe(true);
  });

  it('renders plain confirm card and enforces [y/N] safe default on empty/EOF input', async () => {
    const cwd = createTempDir();
    const prompts: string[] = [];
    const { client } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'write_file',
            args: { path: 'note.txt', content: 'hi' },
          },
        ],
        usage: { promptTokens: 100, candidatesTokens: 20, totalTokens: 120 },
      },
      {
        text: 'Aborted as requested.',
        functionCalls: [],
        usage: { promptTokens: 140, candidatesTokens: 15, totalTokens: 155 },
      },
    ]);

    let stdout = '';
    const code = await runCli(['-p', 'create note.txt'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      promptLine: async (prompt) => {
        prompts.push(prompt);
        return '';
      },
    });

    expect(code).toBe(0);
    expect(prompts).toEqual(['[confirm] Approve write_file? [y/N]: ']);
    expect(ANSI_ESCAPE_RE.test(stdout)).toBe(false);
    expect(stdout).toContain('[tool] write_file(');
    expect(stdout).toContain('"content":"<1 lines, 2 bytes>"');
    expect(stdout).toContain('| ! CONFIRM: write_file');
    expect(stdout).toContain('| path:    note.txt');
    expect(stdout).toContain('| content: 1 lines (2 bytes)');
    expect(stdout).toContain('[tool] write_file -> error: User denied');
    expect(stdout).toContain('Aborted as requested.');
    // Multi-step turn footer reports aggregated turn usage (100+140 in, 20+15 out)
    expect(stdout).toContain(
      '[tokens: in=240, out=35, session=275 / 50000 (1%) | steps: 2/10]',
    );
    expect(fs.existsSync(path.join(cwd, 'note.txt'))).toBe(false);
  });

  it('supports interactive REPL mode with greeting, turns, slash commands, unknown guard, and literal escape', async () => {
    const cwd = createTempDir();
    const { client, calls } = createMockLlm([
      {
        text: 'REPL reply',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 15, totalTokens: 75 },
      },
      {
        text: 'Literal path reply',
        functionCalls: [],
        usage: { promptTokens: 70, candidatesTokens: 10, totalTokens: 80 },
      },
    ]);

    const inputs = [
      'hello repl',
      '/usag',
      '/usage',
      ' /etc/hosts',
      '/clear',
      '/exit',
    ];
    const prompts: string[] = [];
    let stdout = '';

    const code = await runCli(
      ['--model', 'gemini-2.5-flash', '--token-budget', '2000'],
      {
        env: { GEMINI_API_KEY: 'test-key' },
        cwd,
        stdout: (s) => {
          stdout += s;
        },
        stderr: () => {},
        createLlmClient: () => client,
        promptLine: async (prompt) => {
          prompts.push(prompt);
          return inputs.shift() ?? null;
        },
      },
    );

    expect(code).toBe(0);
    expect(prompts).toEqual([
      'takt> ',
      'takt> ',
      'takt> ',
      'takt> ',
      'takt> ',
      'takt> ',
    ]);
    expect(ANSI_ESCAPE_RE.test(stdout)).toBe(false);
    expect(stdout).toContain(
      `Takt v${getPackageVersion()} (model: gemini-2.5-flash, workspace: ${path.basename(cwd)}, budget: 2,000 tokens). Type /help or /exit.`,
    );
    expect(stdout).toContain('REPL reply');
    expect(stdout).toContain(
      '[tokens: in=60, out=15, session=75 / 2000 (4%) | steps: 1/10]',
    );
    expect(stdout).toContain('Unknown command "/usag". Try: /usage');
    expect(stdout).toContain('Remaining:  1925 tokens');
    expect(stdout).toContain('Literal path reply');
    expect(stdout).toContain('Conversation history cleared.');
    expect(calls).toHaveLength(2);
  });

  it('renders TTY-styled banner, confirm card, and footer when isTTY is true, and suppresses ANSI under --no-color', async () => {
    const cwd = createTempDir();
    const { client: ttyClient } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'write_file',
            args: { path: 'a.txt', content: 'hello' },
          },
        ],
        usage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
      },
      {
        text: 'Done!',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 10, totalTokens: 70 },
      },
    ]);

    const ttyInputs = ['create a.txt', 'n', '/exit'];
    const ttyPrompts: string[] = [];
    let ttyStdout = '';
    let ttyStderr = '';

    const ttyCode = await runCli([], {
      env: {
        GEMINI_API_KEY: 'test-key',
        WT_SESSION: '1',
        TERM: 'xterm-256color',
      },
      cwd,
      isTTY: true,
      stderrIsTTY: true,
      columns: 80,
      stdout: (s) => {
        ttyStdout += s;
      },
      stderr: (s) => {
        ttyStderr += s;
      },
      createLlmClient: () => ttyClient,
      promptLine: async (prompt) => {
        ttyPrompts.push(prompt);
        return ttyInputs.shift() ?? null;
      },
    });

    expect(ttyCode).toBe(0);
    expect(ANSI_ESCAPE_RE.test(ttyStdout)).toBe(true);
    expect(ttyStdout).toContain(`Takt v${getPackageVersion()}`);
    expect(ttyStdout).toContain('┃');
    expect(ttyStdout).toContain('CONFIRM: write_file');
    expect(ttyStdout).toContain('steps: 2/10');
    expect(ttyPrompts.some((p) => p.includes('Approve write_file? [y/N]: '))).toBe(
      true,
    );
    expect(ttyStderr).toContain('Thinking...');
    expect(ttyStderr.endsWith('\r\x1b[2K')).toBe(true);

    // Now run with --no-color on a TTY and verify zero ANSI SGR sequences on stdout
    const { client: noColorClient } = createMockLlm([
      {
        text: 'Plain TTY reply',
        functionCalls: [],
        usage: { promptTokens: 30, candidatesTokens: 10, totalTokens: 40 },
      },
    ]);
    let noColorStdout = '';
    const noColorInputs = ['hi', '/exit'];

    const noColorCode = await runCli(['--no-color'], {
      env: {
        GEMINI_API_KEY: 'test-key',
        WT_SESSION: '1',
        TERM: 'xterm-256color',
      },
      cwd,
      isTTY: true,
      stderrIsTTY: false,
      stdout: (s) => {
        noColorStdout += s;
      },
      stderr: () => {},
      createLlmClient: () => noColorClient,
      promptLine: async () => noColorInputs.shift() ?? null,
    });

    expect(noColorCode).toBe(0);
    expect(ANSI_ESCAPE_RE.test(noColorStdout)).toBe(false);
    expect(noColorStdout).toContain('Plain TTY reply');
  });
});
