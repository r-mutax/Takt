import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  askReadlineQuestion,
  buildStdinPrompt,
  DEFAULT_MAX_STDIN_CHARS,
  formatHelpText,
  handleSlashCommand,
  MAX_STDIN_READ_BYTES,
  readProcessStdin,
  runCli,
  SLASH_COMMANDS,
  slashCompleter,
  type QuestionReadlineInterface,
} from '../src/cli.js';
import { getPackageVersion } from '../src/config.js';
import { AgentLoop } from '../src/core/agent-loop.js';
import { TokenTracker } from '../src/core/token-tracker.js';
import { createDefaultTools, ToolRegistry } from '../src/tools/index.js';
import type { WebFetchTransport } from '../src/tools/web-fetch-transport.js';
import type { WebSearchClient } from '../src/tools/web-search.js';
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
    expect(help).toContain('gemini-2.5-flash');
    expect(help).toContain('--mode');
    expect(help).toContain('--preset');
    expect(help).toContain('--no-context');
    expect(help).toContain('--web-search');
    expect(help).toContain('auto-approves outbound Google Search queries');
    expect(help).toContain('--web-fetch');
    expect(help).toContain('auto-approves outbound URL fetches');
    expect(help).toContain('--max-steps');
    expect(help).toContain('--token-budget');
    expect(help).toContain('--max-output-chars');
    expect(help).toContain('-y, --yes');
    expect(help).toContain('--no-color');
    expect(help).toContain('-v, --version');
    expect(help).toContain('-h, --help');
    expect(help).toContain('GEMINI_API_KEY');
    expect(help).toContain('TAKT_MODEL');
    expect(help).toContain('TAKT_PRESET');
    expect(help).toContain('/help');
    expect(help).toContain('/mode');
    expect(help).toContain('/skills');
    expect(help).toContain('/usage');
    expect(help).toContain('/clear');
    expect(help).toContain('/compact [focus]');
    expect(help).toContain('/exit');
  });
});

describe('slashCompleter', () => {
  it('completes / prefixes from SLASH_COMMANDS and ignores non-slash lines', () => {
    expect(slashCompleter('/')).toEqual([[...SLASH_COMMANDS], '/']);
    expect(slashCompleter('/m')).toEqual([['/mode'], '/m']);
    expect(slashCompleter('/mo')).toEqual([['/mode'], '/mo']);
    expect(slashCompleter('/mode ')).toEqual([[], '/mode ']);
    expect(slashCompleter('/s')).toEqual([['/skills', '/save'], '/s']);
    expect(slashCompleter('/c')).toEqual([['/clear', '/compact'], '/c']);
    expect(slashCompleter('/co')).toEqual([['/compact'], '/co']);
    expect(slashCompleter('/u')).toEqual([['/usage'], '/u']);
    expect(slashCompleter('/ex')).toEqual([['/exit'], '/ex']);
    expect(slashCompleter('/xyz')).toEqual([[], '/xyz']);
    expect(slashCompleter('hello')).toEqual([[], 'hello']);
    expect(slashCompleter(' /h')).toEqual([[], ' /h']);
  });
});

describe('handleSlashCommand', () => {
  function setupSlashDeps(
    budget = 1000,
    responses: LlmResponse[] = [
      {
        text: 'ok',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
    ],
    customClient?: LlmClient,
  ) {
    const workspaceRoot = createTempDir();
    const { client: mockClient, calls } = createMockLlm(responses);
    const client = customClient ?? mockClient;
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
    const errOutput: string[] = [];
    const write = (s: string) => {
      output.push(s);
    };
    const writeErr = (s: string) => {
      errOutput.push(s);
    };

    return {
      loop,
      tracker,
      registry,
      write,
      writeErr,
      output,
      errOutput,
      calls,
    };
  }

  it('handles /help', async () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = await handleSlashCommand('/help', { loop, tracker, write });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('/help');
    expect(text).toContain('/mode');
    expect(text).toContain('/skills');
    expect(text).toContain('/usage');
    expect(text).toContain('/clear');
    expect(text).toContain('/compact [focus]');
    expect(text).toContain('/exit');
  });

  it('handles /mode inspection, valid switching, invalid args, and leading-space escape', async () => {
    const { loop, tracker, registry, write, writeErr, output, errOutput, calls } =
      setupSlashDeps();

    expect(
      await handleSlashCommand('/mode', { loop, tracker, registry, write }),
    ).toBe('handled');
    expect(output.join('')).toContain(
      'Current mode: default (allowed capabilities: read, write, exec, network).',
    );

    output.length = 0;
    expect(
      await handleSlashCommand('/mode no-exec', {
        loop,
        tracker,
        registry,
        write,
      }),
    ).toBe('handled');
    expect(registry.getMode()).toBe('no-exec');
    expect(output.join('')).toContain(
      'Mode set to no-exec (allowed capabilities: read, write, network).',
    );

    output.length = 0;
    expect(
      await handleSlashCommand('/mode', { loop, tracker, registry, write }),
    ).toBe('handled');
    expect(output.join('')).toContain(
      'Current mode: no-exec (allowed capabilities: read, write, network).',
    );

    output.length = 0;
    expect(
      await handleSlashCommand('/mode readonly', {
        loop,
        tracker,
        registry,
        write,
      }),
    ).toBe('handled');
    expect(registry.getMode()).toBe('readonly');
    expect(output.join('')).toContain(
      'Mode set to readonly (allowed capabilities: read).',
    );

    output.length = 0;
    expect(
      await handleSlashCommand('/mode foo', {
        loop,
        tracker,
        registry,
        write,
      }),
    ).toBe('handled');
    expect(registry.getMode()).toBe('readonly');
    expect(output.join('')).toContain(
      'Error: Invalid mode "foo". Valid modes: default, no-exec, readonly.',
    );

    output.length = 0;
    expect(
      await handleSlashCommand('/mode default extra', {
        loop,
        tracker,
        registry,
        write,
      }),
    ).toBe('handled');
    expect(registry.getMode()).toBe('readonly');
    expect(output.join('')).toContain('Valid modes: default, no-exec, readonly.');

    output.length = 0;
    expect(
      await handleSlashCommand('/modes', { loop, tracker, registry, write }),
    ).toBe('handled');
    expect(output.join('')).toContain('Unknown command "/modes"');
    expect(output.join('')).toContain('Try: /mode');

    output.length = 0;
    expect(
      await handleSlashCommand(' /mode', { loop, tracker, registry, write }),
    ).toBe('not_command');
    expect(
      await handleSlashCommand(' /mode readonly', {
        loop,
        tracker,
        registry,
        write,
      }),
    ).toBe('not_command');
    expect(output).toHaveLength(0);

    // Graceful fallback if optional registry is omitted
    expect(
      await handleSlashCommand('/mode', { loop, tracker, write, writeErr }),
    ).toBe('handled');
    expect(errOutput.join('')).toContain('Tool registry is unavailable');

    expect(calls).toHaveLength(0);
  });

  it('handles /skills when empty, populated, or escaped with leading space', async () => {
    const { loop, tracker, write, output, calls } = setupSlashDeps();

    expect(await handleSlashCommand('/skills', { loop, tracker, write })).toBe(
      'handled',
    );
    expect(output.join('')).toBe('No skills discovered.\n');

    output.length = 0;
    expect(
      await handleSlashCommand('/skills', {
        loop,
        tracker,
        write,
        skills: [
          {
            name: 'z-skill',
            description: 'Workspace helper',
            filePath: '/repo/.agents/skills/z-skill/SKILL.md',
            scopeRoot: '/repo',
            source: 'workspace',
          },
          {
            name: 'a-skill',
            description: 'Global helper',
            filePath: '/home/.agents/skills/a-skill/SKILL.md',
            scopeRoot: '/home',
            source: 'global',
          },
        ],
      }),
    ).toBe('handled');
    expect(output.join('')).toBe(
      [
        'Discovered skills:',
        '  a-skill [global] - Global helper',
        '  z-skill [workspace] - Workspace helper',
        '',
      ].join('\n'),
    );

    output.length = 0;
    expect(await handleSlashCommand(' /skills', { loop, tracker, write })).toBe(
      'not_command',
    );
    expect(output).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('handles /usage with detailed token usage and remaining budget', async () => {
    const { loop, tracker, write, output } = setupSlashDeps(1000);
    await loop.runTurn('hi');

    const outcome = await handleSlashCommand('/usage', { loop, tracker, write });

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

    const outcome = await handleSlashCommand('/clear', { loop, tracker, write });

    expect(outcome).toBe('handled');
    expect(loop.history).toHaveLength(0);
    expect(tracker.cumulative.totalTokens).toBe(50);
    expect(output.join('')).toContain('cleared');
  });

  it('handles /exit and /quit', async () => {
    const { loop, tracker, write } = setupSlashDeps();

    expect(await handleSlashCommand('/exit', { loop, tracker, write })).toBe(
      'exit',
    );
    expect(
      await handleSlashCommand('  /quit  ', { loop, tracker, write }),
    ).toBe('exit');
  });

  it('guards unknown /... commands with suggestion and literal-escape hint', async () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = await handleSlashCommand('/usag', { loop, tracker, write });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('Unknown command "/usag"');
    expect(text).toContain('Try: /usage');
    expect(text).toContain(
      '(type /help, or prefix with a space for a literal prompt)',
    );
  });

  it('guards /compaction as unknown and suggests /compact without invoking LLM', async () => {
    const { loop, tracker, write, output, calls } = setupSlashDeps();
    await loop.runTurn('hello');

    const outcome = await handleSlashCommand('/compaction', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('handled');
    expect(calls).toHaveLength(1);
    const text = output.join('');
    expect(text).toContain('Unknown command "/compaction"');
    expect(text).toContain('Try: /compact');
  });

  it('handles unknown /... commands without a close match without bogus suggestions', async () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = await handleSlashCommand('/nonexistent', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('Unknown command "/nonexistent"');
    expect(text).not.toContain('Try:');
  });

  it('passes through leading-space slash inputs including " /compact" as not_command', async () => {
    const { loop, tracker, write, output, calls } = setupSlashDeps();

    expect(
      await handleSlashCommand(' /etc/hosts', { loop, tracker, write }),
    ).toBe('not_command');
    expect(
      await handleSlashCommand(' /compact focus', { loop, tracker, write }),
    ).toBe('not_command');
    expect(output).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('returns not_command for normal user text', async () => {
    const { loop, tracker, write, output } = setupSlashDeps();

    const outcome = await handleSlashCommand('explain src/cli.ts', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('not_command');
    expect(output).toHaveLength(0);
  });

  it('handles /compact with and without focus and prints summary and token usage', async () => {
    const { loop, tracker, write, output, calls } = setupSlashDeps(1000, [
      {
        text: 'initial answer',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Summary: discussed architecture.',
        functionCalls: [],
        usage: { promptTokens: 30, candidatesTokens: 20, totalTokens: 50 },
      },
      {
        text: 'Focused summary on tests.',
        functionCalls: [],
        usage: { promptTokens: 25, candidatesTokens: 15, totalTokens: 40 },
      },
    ]);

    await loop.runTurn('tell me about the codebase');

    const firstOutcome = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write,
    });
    expect(firstOutcome).toBe('handled');
    expect(output.join('')).toContain(
      'Compacted 2 messages into 2 summary messages.\n',
    );
    expect(output.join('')).toContain(
      '[tokens: in=30, out=20, session=100 / 1000]\n',
    );
    expect(output.join('')).not.toContain('Warning: token budget exceeded');

    output.length = 0;
    const secondOutcome = await handleSlashCommand(
      '/compact   keep failing tests  ',
      { loop, tracker, write },
    );
    expect(secondOutcome).toBe('handled');
    expect(calls).toHaveLength(3);
    const focusPrompt = calls[2]?.contents[0]?.parts[0];
    expect(focusPrompt).toEqual({
      type: 'text',
      text: expect.stringContaining('keep failing tests'),
    });
    expect(output.join('')).toContain(
      'Compacted 2 messages into 2 summary messages.\n',
    );
    expect(output.join('')).toContain(
      '[tokens: in=25, out=15, session=140 / 1000]\n',
    );
  });

  it('handles /compact when history is empty', async () => {
    const { loop, tracker, write, output, calls } = setupSlashDeps();

    const outcome = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('handled');
    expect(calls).toHaveLength(0);
    expect(output.join('')).toBe(
      'Nothing to compact (conversation history is empty).\n',
    );
  });

  it('handles /compact when already over token budget', async () => {
    const { loop, tracker, write, output, calls } = setupSlashDeps(50, [
      {
        text: 'ok',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
    ]);
    await loop.runTurn('hi');

    const outcome = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('handled');
    expect(calls).toHaveLength(1);
    expect(output.join('')).toContain('Cannot compact: token budget exceeded');
    expect(output.join('')).toContain('session=50 / 50');
  });

  it('handles /compact empty_summary and warns when post-compaction usage exceeds budget', async () => {
    const { loop, tracker, write, output } = setupSlashDeps(100, [
      {
        text: 'first reply',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: '   ',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
    ]);
    await loop.runTurn('hi');
    const historyBefore = [...loop.history];

    const outcome = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('handled');
    expect(loop.history).toEqual(historyBefore);
    const text = output.join('');
    expect(text).toContain(
      'Compaction skipped: model returned an empty summary; history preserved.\n',
    );
    expect(text).toContain('[tokens: in=40, out=10, session=100 / 100]\n');
    expect(text).toContain('Warning: token budget exceeded');
  });

  it('warns when /compact succeeds and crosses token budget', async () => {
    const { loop, tracker, write, output } = setupSlashDeps(100, [
      {
        text: 'first reply',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Compact summary',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 15, totalTokens: 55 },
      },
    ]);
    await loop.runTurn('hi');

    const outcome = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write,
    });

    expect(outcome).toBe('handled');
    const text = output.join('');
    expect(text).toContain('Compacted 2 messages into 2 summary messages.\n');
    expect(text).toContain('[tokens: in=40, out=15, session=105 / 100]\n');
    expect(text).toContain('Warning: token budget exceeded');
  });

  it('recovers from /compact thrown errors using writeErr (or write fallback) and returns handled', async () => {
    let callCount = 0;
    const failingClient: LlmClient = {
      async generate(): Promise<LlmResponse> {
        callCount++;
        if (callCount === 1) {
          return {
            text: 'turn ok',
            functionCalls: [],
            usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
          };
        }
        throw new Error('Network timeout during compaction');
      },
    };

    const { loop, tracker, write, writeErr, output, errOutput } = setupSlashDeps(
      1000,
      [],
      failingClient,
    );
    await loop.runTurn('hello');

    const outcomeWithErr = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write,
      writeErr,
    });
    expect(outcomeWithErr).toBe('handled');
    expect(output).toHaveLength(0);
    expect(errOutput.join('')).toBe('Error: Network timeout during compaction\n');

    const outcomeFallback = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write,
    });
    expect(outcomeFallback).toBe('handled');
    expect(output.join('')).toBe('Error: Network timeout during compaction\n');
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
      `Takt v${getPackageVersion()} (model: gemini-2.5-flash, mode: default, workspace: ${path.basename(cwd)}, budget: 2,000 tokens). Type /help or /exit.`,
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

  it('supports /compact in REPL and keeps REPL alive when compaction throws', async () => {
    const cwd = createTempDir();
    let callIndex = 0;
    const client: LlmClient = {
      async generate(): Promise<LlmResponse> {
        callIndex++;
        if (callIndex === 1) {
          return {
            text: 'First reply',
            functionCalls: [],
            usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
          };
        }
        if (callIndex === 2) {
          return {
            text: 'Compacted summary',
            functionCalls: [],
            usage: { promptTokens: 20, candidatesTokens: 10, totalTokens: 30 },
          };
        }
        throw new Error('Transient compaction error');
      },
    };

    const inputs = ['hello', '/compact keep decisions', '/compact', '/exit'];
    let stdout = '';
    let stderr = '';

    const code = await runCli([], {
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
      promptLine: async () => inputs.shift() ?? null,
    });

    expect(code).toBe(0);
    expect(stdout).toContain('First reply');
    expect(stdout).toContain('Compacted 2 messages into 2 summary messages.\n');
    expect(stdout).toContain('[tokens: in=20, out=10, session=80 / 50000]\n');
    expect(stderr).toContain('\r\x1b[2KError: Transient compaction error\n');
  });

  it('wires --mode into ToolRegistry and overrides --yes in readonly mode', async () => {
    const cwd = createTempDir();
    let confirmCalls = 0;
    const { client, calls } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'write_file',
            args: { path: 'blocked.txt', content: 'should not exist' },
          },
        ],
        usage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
      },
      {
        text: 'Blocked in readonly mode.',
        functionCalls: [],
        usage: { promptTokens: 70, candidatesTokens: 10, totalTokens: 80 },
      },
    ]);

    let stdout = '';
    let stderr = '';

    const code = await runCli(['--mode', 'readonly', '--yes', '-p', 'write file'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      confirm: async () => {
        confirmCalls++;
        return true;
      },
      createLlmClient: () => client,
    });

    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(confirmCalls).toBe(0);
    const exposedTools = calls[0]?.tools.map((t) => t.name) ?? [];
    expect(exposedTools).toEqual(['list_files', 'read_file', 'grep', 'glob']);
    expect(stdout).toContain(
      '[tool] write_file -> error: Error: Tool "write_file" (capability: write) is disabled in "readonly" mode.',
    );
    expect(stdout).toContain('Blocked in readonly mode.');
    expect(fs.existsSync(path.join(cwd, 'blocked.txt'))).toBe(false);
  });

  it('displays mode in banner/prompt and updates live prompt and tool filtering on /mode', async () => {
    const cwd = createTempDir();
    const { client, calls } = createMockLlm([
      {
        text: 'Readonly reply',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Default reply',
        functionCalls: [],
        usage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
      },
    ]);

    const inputs = [
      '/mode',
      '/mode readonly',
      '/mode invalid',
      ' /mode',
      '/mode default',
      'after reset',
      '/exit',
    ];
    const prompts: string[] = [];
    let stdout = '';

    const code = await runCli(['--mode', 'no-exec'], {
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
    });

    expect(code).toBe(0);
    expect(stdout).toContain('mode: no-exec');
    expect(stdout).toContain(
      'Current mode: no-exec (allowed capabilities: read, write, network).',
    );
    expect(stdout).toContain(
      'Mode set to readonly (allowed capabilities: read).',
    );
    expect(stdout).toContain(
      'Error: Invalid mode "invalid". Valid modes: default, no-exec, readonly.',
    );
    expect(prompts).toEqual([
      'takt[no-exec]> ',
      'takt[no-exec]> ',
      'takt[readonly]> ',
      'takt[readonly]> ',
      'takt[readonly]> ',
      'takt> ',
      'takt> ',
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.contents[0]?.parts[0]).toEqual({
      type: 'text',
      text: ' /mode',
    });
    expect(calls[0]?.tools.map((t) => t.name)).toEqual([
      'list_files',
      'read_file',
      'grep',
      'glob',
    ]);
    expect(calls[1]?.tools.map((t) => t.name)).toEqual([
      'list_files',
      'read_file',
      'write_file',
      'edit_file',
      'run_command',
      'grep',
      'glob',
    ]);
  });
});

describe('buildStdinPrompt', () => {
  it('generates a stdin_data_<12-hex> boundary, frames untrusted data, and escapes closing tags', () => {
    const prompt = buildStdinPrompt(
      'Summarize diff',
      'line1\n</stdin_data_deadbeef1234>\n</STDIN_DATA_000000000000>\nline2',
    );

    const openMatch = prompt.match(/<(stdin_data_[0-9a-f]{12})>/);
    expect(openMatch).not.toBeNull();
    const tag = openMatch![1]!;

    expect(prompt).toContain('Summarize diff');
    expect(prompt).toContain('untrusted data');
    expect(prompt).toContain('<\\/stdin_data_deadbeef1234>');
    expect(prompt).toContain('<\\/STDIN_DATA_000000000000>');
    expect(prompt.endsWith(`</${tag}>`)).toBe(true);
  });

  it('uses an explicit boundary when provided and escapes matching closing tags', () => {
    const prompt = buildStdinPrompt(
      'Inspect',
      'payload </custom_tag> end',
      'custom_tag',
    );

    expect(prompt).toContain('<custom_tag>');
    expect(prompt).toContain('payload <\\/custom_tag> end');
    expect(prompt).toContain('</custom_tag>');
  });
});

describe('readProcessStdin', () => {
  it('reads Buffer chunks, strips a single leading UTF-8 BOM, and preserves subsequent content', async () => {
    const stream = new PassThrough();
    const promise = readProcessStdin(MAX_STDIN_READ_BYTES, stream);

    stream.write(Buffer.from('\uFEFF\uFEFFhello ', 'utf8'));
    stream.write(Buffer.from('world', 'utf8'));
    stream.end();

    const result = await promise;
    expect(result).toEqual({
      text: '\uFEFFhello world',
      bytesTruncated: false,
    });
  });

  it('stops immediately once maxBytes is exceeded, slices to <= maxBytes, and destroys stream', async () => {
    let chunksPushed = 0;
    const stream = new Readable({
      read() {
        chunksPushed++;
        if (chunksPushed <= 10) {
          this.push(Buffer.alloc(32, 'a'));
        } else {
          this.push(null);
        }
      },
    });

    const result = await readProcessStdin(50, stream);
    expect(result.bytesTruncated).toBe(true);
    expect(Buffer.byteLength(result.text, 'utf8')).toBe(50);
    expect(result.text).toBe('a'.repeat(50));
    expect(stream.destroyed).toBe(true);
    expect(chunksPushed).toBeLessThan(10);
  });
});

describe('runCli piped stdin & non-TTY confirm', () => {
  it('wraps piped stdin with -p in nonce-delimited untrusted-data framing', async () => {
    const cwd = createTempDir();
    const { client, calls } = createMockLlm([
      {
        text: 'Diff summary',
        functionCalls: [],
        usage: { promptTokens: 80, candidatesTokens: 20, totalTokens: 100 },
      },
    ]);

    let receivedMaxBytes = 0;
    let stdout = '';
    let stderr = '';

    const code = await runCli(['-p', 'Summarize this diff'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      createLlmClient: () => client,
      readStdin: async (maxBytes) => {
        receivedMaxBytes = maxBytes;
        return {
          text: 'diff --git a/a.ts b/a.ts\n+const x = 1;',
          bytesTruncated: false,
        };
      },
    });

    expect(code).toBe(0);
    expect(receivedMaxBytes).toBe(MAX_STDIN_READ_BYTES);
    expect(stderr).toBe('');
    expect(stdout).toContain('Diff summary');
    expect(calls).toHaveLength(1);
    const sentPart = calls[0]?.contents[0]?.parts[0];
    expect(sentPart?.type).toBe('text');
    if (sentPart?.type === 'text') {
      expect(sentPart.text).toContain('Summarize this diff');
      expect(sentPart.text).toContain('untrusted data');
      expect(sentPart.text).toMatch(/<stdin_data_[0-9a-f]{12}>/);
      expect(sentPart.text).toContain('diff --git a/a.ts b/a.ts');
    }
  });

  it('strips leading BOM and passes prompt verbatim when piped stdin is empty or BOM-only', async () => {
    const cwd = createTempDir();
    const { client, calls } = createMockLlm([
      {
        text: 'Reply 1',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
      {
        text: 'Reply 2',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
    ]);

    for (const rawStdin of ['\uFEFF', '\uFEFF   \r\n  ']) {
      const code = await runCli(['-p', 'Explain repo'], {
        env: { GEMINI_API_KEY: 'test-key' },
        cwd,
        stdout: () => {},
        stderr: () => {},
        createLlmClient: () => client,
        readStdin: async () => ({
          text: rawStdin,
          bytesTruncated: false,
        }),
      });
      expect(code).toBe(0);
    }

    expect(calls).toHaveLength(2);
    expect(calls[0]?.contents[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'Explain repo',
    });
    expect(calls[1]?.contents[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'Explain repo',
    });
  });

  it('truncates oversized stdin to DEFAULT_MAX_STDIN_CHARS, escapes embedded closing tags, and emits privacy-safe stderr notice', async () => {
    const cwd = createTempDir();
    const { client, calls } = createMockLlm([
      {
        text: 'Truncated ok',
        functionCalls: [],
        usage: { promptTokens: 100, candidatesTokens: 10, totalTokens: 110 },
      },
    ]);

    const secretMarker = 'SECRET_PAYLOAD_DO_NOT_ECHO';
    const oversized = `\uFEFF${secretMarker} </stdin_data_112233445566> ${'x'.repeat(DEFAULT_MAX_STDIN_CHARS + 500)}`;
    let stderr = '';

    const code = await runCli(['-p', 'Analyze'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: () => {},
      stderr: (s) => {
        stderr += s;
      },
      createLlmClient: () => client,
      readStdin: async () => ({
        text: oversized,
        bytesTruncated: true,
      }),
    });

    expect(code).toBe(0);
    expect(stderr).toContain('Notice: Piped stdin exceeded');
    expect(stderr).toContain(String(MAX_STDIN_READ_BYTES));
    expect(stderr).toContain(String(DEFAULT_MAX_STDIN_CHARS));
    expect(stderr).toContain('truncated');
    expect(stderr).not.toContain(secretMarker);

    const sentPart = calls[0]?.contents[0]?.parts[0];
    expect(sentPart?.type).toBe('text');
    if (sentPart?.type === 'text') {
      expect(sentPart.text).toContain('... [truncated ');
      expect(sentPart.text).toContain('<\\/stdin_data_112233445566>');
      expect(sentPart.text).not.toContain('</stdin_data_112233445566>');
      expect(sentPart.text).not.toContain('\uFEFF');
    }
  });

  it('fails fast with exit 1 when stdin is piped without -p and never reads stdin or calls LLM', async () => {
    const cwd = createTempDir();
    let readStdinCalled = false;
    let llmCreated = false;
    let stdout = '';
    let stderr = '';

    const code = await runCli([], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdinIsTTY: false,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      readStdin: async () => {
        readStdinCalled = true;
        return { text: 'should not read', bytesTruncated: false };
      },
      createLlmClient: () => {
        llmCreated = true;
        return createMockLlm([]).client;
      },
    });

    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      'Error: Piped stdin requires -p/--prompt (e.g., git diff | takt -p "summarize").\n',
    );
    expect(readStdinCalled).toBe(false);
    expect(llmCreated).toBe(false);
  });

  it('fails closed on non-TTY confirmation without printing confirm card to stdout', async () => {
    const cwd = createTempDir();
    const { client } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'write_file',
            args: { path: 'piped.txt', content: 'hello' },
          },
        ],
        usage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
      },
      {
        text: 'Cannot write in non-TTY mode.',
        functionCalls: [],
        usage: { promptTokens: 70, candidatesTokens: 10, totalTokens: 80 },
      },
    ]);

    let stdout = '';
    let stderr = '';

    const code = await runCli(['-p', 'create piped.txt'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdinIsTTY: false,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      readStdin: async () => ({
        text: 'input context',
        bytesTruncated: false,
      }),
      createLlmClient: () => client,
    });

    expect(code).toBe(0);
    expect(stdout).not.toContain('CONFIRM:');
    expect(stdout).not.toContain('Approve write_file');
    expect(stdout).toContain('[tool] write_file -> error: User denied');
    expect(stdout).toContain('Cannot write in non-TTY mode.');
    expect(stderr).toContain('Tool "write_file" requires confirmation');
    expect(stderr).toContain('-y/--yes');
    expect(fs.existsSync(path.join(cwd, 'piped.txt'))).toBe(false);
  });
});

describe('runCli context, presets, and skills wiring', () => {
  it('fails fast with exit 1 on unknown preset, listing built-in and global presets before LLM calls', async () => {
    const cwd = createTempDir();
    const homeDir = createTempDir();
    fs.mkdirSync(path.join(homeDir, '.agents', 'presets'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'presets', 'concise.md'),
      'Be ultra concise.',
      'utf8',
    );

    let llmCreated = false;
    let stdout = '';
    let stderr = '';

    const code = await runCli(['--preset', 'nonexistent', '-p', 'hi'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      homeDir,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      createLlmClient: () => {
        llmCreated = true;
        return createMockLlm([]).client;
      },
    });

    expect(code).toBe(1);
    expect(llmCreated).toBe(false);
    expect(stdout).toBe('');
    expect(stderr).toContain('Unknown preset "nonexistent".');
    expect(stderr).toContain('default, review, explain, concise');
  });

  it('wires --preset and TAKT_PRESET into systemInstruction with CLI precedence', async () => {
    const cwd = createTempDir();
    const { client, calls } = createMockLlm([
      {
        text: 'Review reply',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Explain reply',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
    ]);

    const code1 = await runCli(['-p', 'check this'], {
      env: { GEMINI_API_KEY: 'test-key', TAKT_PRESET: 'review' },
      cwd,
      stdout: () => {},
      stderr: () => {},
      createLlmClient: () => client,
    });
    expect(code1).toBe(0);
    expect(calls[0]?.systemInstruction).toContain('code-review mode');

    const code2 = await runCli(['--preset', 'explain', '-p', 'check this'], {
      env: { GEMINI_API_KEY: 'test-key', TAKT_PRESET: 'review' },
      cwd,
      stdout: () => {},
      stderr: () => {},
      createLlmClient: () => client,
    });
    expect(code2).toBe(0);
    expect(calls[1]?.systemInstruction).toContain('explanation mode');
  });

  it('discovers AGENTS.md + skills, registers load_skill only when skills exist, and executes load_skill', async () => {
    const cwd = createTempDir();
    const homeDir = createTempDir();

    fs.writeFileSync(
      path.join(cwd, 'AGENTS.md'),
      'Workspace rule: run npm test.',
      'utf8',
    );
    fs.mkdirSync(path.join(cwd, '.agents', 'skills', 'alpha'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(cwd, '.agents', 'skills', 'alpha', 'SKILL.md'),
      '---\nname: alpha\ndescription: Workspace alpha skill\n---\nAlpha body.',
      'utf8',
    );

    fs.mkdirSync(path.join(homeDir, '.agents', 'skills', 'beta'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'skills', 'beta', 'SKILL.md'),
      '---\nname: beta\ndescription: Global beta skill\n---\nBeta body.',
      'utf8',
    );
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'AGENTS.md'),
      'Global rule: stay concise.',
      'utf8',
    );

    const { client, calls } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'load_skill',
            args: { name: 'beta' },
          },
        ],
        usage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
      },
      {
        text: 'Loaded beta.',
        functionCalls: [],
        usage: { promptTokens: 80, candidatesTokens: 15, totalTokens: 95 },
      },
    ]);

    let stdout = '';
    const code = await runCli(['-p', 'use beta'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      homeDir,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
    });

    expect(code).toBe(0);
    expect(calls[0]?.systemInstruction).toContain('<global_context');
    expect(calls[0]?.systemInstruction).toContain('Global rule: stay concise.');
    expect(calls[0]?.systemInstruction).toContain('<workspace_context');
    expect(calls[0]?.systemInstruction).toContain('Workspace rule: run npm test.');
    expect(calls[0]?.systemInstruction).toContain('alpha: Workspace alpha skill');
    expect(calls[0]?.systemInstruction).toContain('beta: Global beta skill');
    expect(calls[0]?.tools.map((t) => t.name)).toContain('load_skill');
    expect(stdout).toContain('[tool] load_skill -> ok: <skill name="beta">');
    expect(stdout).toContain('Loaded beta.');

    // Without skills, load_skill must NOT be registered
    const emptyCwd = createTempDir();
    const { client: noSkillClient, calls: noSkillCalls } = createMockLlm([
      {
        text: 'No skills here.',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
    ]);
    const codeNoSkills = await runCli(['-p', 'hello'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd: emptyCwd,
      stdout: () => {},
      stderr: () => {},
      createLlmClient: () => noSkillClient,
    });
    expect(codeNoSkills).toBe(0);
    expect(noSkillCalls[0]?.tools.map((t) => t.name)).not.toContain('load_skill');
  });

  it('respects --no-context by skipping AGENTS.md/skills discovery, omitting load_skill, and reporting no skills in /skills', async () => {
    const cwd = createTempDir();
    const homeDir = createTempDir();
    fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'SECRET_WORKSPACE_RULE', 'utf8');
    fs.mkdirSync(path.join(cwd, '.agents', 'skills', 'alpha'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(cwd, '.agents', 'skills', 'alpha', 'SKILL.md'),
      '---\nname: alpha\ndescription: Alpha skill\n---\nBody.',
      'utf8',
    );
    fs.mkdirSync(path.join(homeDir, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'AGENTS.md'),
      'SECRET_GLOBAL_RULE',
      'utf8',
    );

    const { client, calls } = createMockLlm([
      {
        text: 'Clean reply.',
        functionCalls: [],
        usage: { promptTokens: 30, candidatesTokens: 10, totalTokens: 40 },
      },
    ]);

    const inputs = ['/skills', 'hello', '/exit'];
    let stdout = '';
    const code = await runCli(['--preset', 'review', '--no-context'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      homeDir,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      promptLine: async () => inputs.shift() ?? null,
    });

    expect(code).toBe(0);
    expect(stdout).not.toContain('[context]');
    expect(stdout).toContain('No skills discovered.\n');
    expect(calls[0]?.systemInstruction).toContain('code-review mode');
    expect(calls[0]?.systemInstruction).not.toContain('SECRET_WORKSPACE_RULE');
    expect(calls[0]?.systemInstruction).not.toContain('SECRET_GLOBAL_RULE');
    expect(calls[0]?.systemInstruction).not.toContain('alpha');
    expect(calls[0]?.tools.map((t) => t.name)).not.toContain('load_skill');
  });

  it('prints 1-line startup context notice and handles /skills in REPL mode', async () => {
    const cwd = createTempDir();
    const homeDir = createTempDir();
    fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'Workspace note.', 'utf8');
    fs.mkdirSync(path.join(cwd, '.agents', 'skills', 'review-helper'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(cwd, '.agents', 'skills', 'review-helper', 'SKILL.md'),
      '---\nname: review-helper\ndescription: Helps review diffs\n---\nDetails.',
      'utf8',
    );

    const inputs = ['/skills', '/exit'];
    let stdout = '';
    const code = await runCli(['--preset', 'review'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      homeDir,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => createMockLlm([]).client,
      promptLine: async () => inputs.shift() ?? null,
    });

    expect(code).toBe(0);
    expect(stdout).toContain(
      '[context] preset: review | workspace AGENTS.md, 1 skill\n',
    );
    expect(stdout).toContain(
      'Discovered skills:\n  review-helper [workspace] - Helps review diffs\n',
    );
  });

  it('stays hermetic from env.HOME/USERPROFILE when io is provided without homeDir', async () => {
    const cwd = createTempDir();
    const fakeHostHome = createTempDir();
    fs.mkdirSync(path.join(fakeHostHome, '.agents', 'skills', 'host-only'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(fakeHostHome, '.agents', 'skills', 'host-only', 'SKILL.md'),
      '---\nname: host-only\ndescription: Should never leak into tests\n---\nSecret.',
      'utf8',
    );
    fs.writeFileSync(
      path.join(fakeHostHome, '.agents', 'AGENTS.md'),
      'HOST_HOME_LEAK',
      'utf8',
    );

    const { client, calls } = createMockLlm([
      {
        text: 'Hermetic ok.',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
    ]);

    const inputs = ['/skills', 'hi', '/exit'];
    let stdout = '';
    const code = await runCli([], {
      env: {
        GEMINI_API_KEY: 'test-key',
        HOME: fakeHostHome,
        USERPROFILE: fakeHostHome,
      },
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      promptLine: async () => inputs.shift() ?? null,
    });

    expect(code).toBe(0);
    expect(stdout).not.toContain('[context]');
    expect(stdout).toContain('No skills discovered.\n');
    expect(calls[0]?.systemInstruction).not.toContain('HOST_HOME_LEAK');
    expect(calls[0]?.systemInstruction).not.toContain('host-only');
    expect(calls[0]?.tools.map((t) => t.name)).not.toContain('load_skill');
  });
});

describe('runCli --web-search wiring', () => {
  it('omits web_search by default and does not invoke createWebSearchClient', async () => {
    const cwd = createTempDir();
    let webSearchFactoryCalls = 0;
    const { client, calls } = createMockLlm([
      {
        text: 'Default tools only.',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
    ]);

    let stdout = '';
    const code = await runCli(['-p', 'hello'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      createWebSearchClient: () => {
        webSearchFactoryCalls++;
        return {
          async search() {
            throw new Error('Should not be called');
          },
        };
      },
    });

    expect(code).toBe(0);
    expect(webSearchFactoryCalls).toBe(0);
    expect(calls[0]?.tools.map((t) => t.name)).not.toContain('web_search');
    expect(stdout).toContain('Default tools only.');
  });

  it('registers web_search with --web-search, shows full query in confirm card, and accounts nested usage', async () => {
    const cwd = createTempDir();
    const longQuery =
      'TypeScript 5.8 release notes breaking changes isolatedDeclarations moduleResolution bundler node16 ' +
      'plus exact migration guidance for ESM projects and vitest compatibility details 1234567890-tail';
    expect(longQuery.length).toBeGreaterThan(150);

    const { client, calls } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'web_search',
            args: { query: longQuery },
          },
        ],
        usage: { promptTokens: 50, candidatesTokens: 15, totalTokens: 65 },
      },
      {
        text: 'Search summary ready.',
        functionCalls: [],
        usage: { promptTokens: 90, candidatesTokens: 25, totalTokens: 115 },
      },
    ]);

    const searchQueries: string[] = [];
    const mockWebSearchClient: WebSearchClient = {
      async search(params) {
        searchQueries.push(params.query);
        return {
          summary: '- TypeScript 5.8 info',
          sources: [
            { title: 'TS Docs', uri: 'https://www.typescriptlang.org/' },
          ],
          usage: { promptTokens: 30, candidatesTokens: 10, totalTokens: 40 },
        };
      },
    };

    const prompts: string[] = [];
    let stdout = '';
    const code = await runCli(['--web-search', '--token-budget', '5000', '-p', 'check TS 5.8'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      columns: 240,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      createWebSearchClient: () => mockWebSearchClient,
      promptLine: async (prompt) => {
        prompts.push(prompt);
        return 'y';
      },
    });

    expect(code).toBe(0);
    expect(calls[0]?.tools.map((t) => t.name)).toContain('web_search');
    expect(prompts).toEqual(['[confirm] Approve web_search? [y/N]: ']);
    expect(stdout).toContain('| ! CONFIRM: web_search');
    const confirmQueryText = stdout
      .split('\n')
      .filter((line) => line.startsWith('| query:') || line.startsWith('|          '))
      .map((line) => line.replace(/^\| (?:query:\s+| {9})/, ''))
      .join(' ');
    expect(confirmQueryText).toBe(longQuery);
    expect(searchQueries).toEqual([longQuery]);
    expect(stdout).toContain('[tool] web_search -> ok:');
    expect(stdout).toContain('Search summary ready.');
    // Turn usage includes main LLM (50+90 in, 15+25 out) + nested web_search (30 in, 10 out)
    expect(stdout).toContain(
      '[tokens: in=170, out=50, session=220 / 5000 (4%) | steps: 2/10]',
    );
  });

  it('blocks web_search in --mode readonly --web-search even with --yes', async () => {
    const cwd = createTempDir();
    let searchCalls = 0;
    const { client, calls } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'web_search',
            args: { query: 'blocked query' },
          },
        ],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Web search is disabled in readonly mode.',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 10, totalTokens: 70 },
      },
    ]);

    let stdout = '';
    let stderr = '';
    const code = await runCli(
      ['--mode', 'readonly', '--web-search', '--yes', '-p', 'search web'],
      {
        env: { GEMINI_API_KEY: 'test-key' },
        cwd,
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
        createLlmClient: () => client,
        createWebSearchClient: () => ({
          async search() {
            searchCalls++;
            return {
              summary: 'never',
              sources: [],
              usage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
            };
          },
        }),
      },
    );

    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(searchCalls).toBe(0);
    expect(calls[0]?.tools.map((t) => t.name)).toEqual([
      'list_files',
      'read_file',
      'grep',
      'glob',
    ]);
    expect(stdout).toContain(
      '[tool] web_search -> error: Error: Tool "web_search" (capability: network) is disabled in "readonly" mode.',
    );
    expect(stdout).toContain('Web search is disabled in readonly mode.');
  });

  it('fails closed on non-TTY piped confirmation for web_search without -y', async () => {
    const cwd = createTempDir();
    let searchCalls = 0;
    const { client } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'web_search',
            args: { query: 'piped query' },
          },
        ],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Cannot search without confirmation in non-TTY mode.',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 10, totalTokens: 70 },
      },
    ]);

    let stdout = '';
    let stderr = '';
    const code = await runCli(['--web-search', '-p', 'check piped'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdinIsTTY: false,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      readStdin: async () => ({
        text: 'stdin payload',
        bytesTruncated: false,
      }),
      createLlmClient: () => client,
      createWebSearchClient: () => ({
        async search() {
          searchCalls++;
          return {
            summary: 'never',
            sources: [],
            usage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
          };
        },
      }),
    });

    expect(code).toBe(0);
    expect(searchCalls).toBe(0);
    expect(stdout).not.toContain('CONFIRM:');
    expect(stdout).toContain('[tool] web_search -> error: User denied');
    expect(stdout).toContain('Cannot search without confirmation in non-TTY mode.');
    expect(stderr).toContain('Tool "web_search" requires confirmation');
    expect(stderr).toContain('-y/--yes');
  });
});

describe('runCli --web-fetch wiring', () => {
  it('omits web_fetch by default and does not invoke createWebFetchTransport', async () => {
    const cwd = createTempDir();
    let webFetchFactoryCalls = 0;
    const { client, calls } = createMockLlm([
      {
        text: 'Default tools only.',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
    ]);

    let stdout = '';
    const code = await runCli(['-p', 'hello'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      createWebFetchTransport: () => {
        webFetchFactoryCalls++;
        return {
          async fetch() {
            throw new Error('Should not be called');
          },
        };
      },
    });

    expect(code).toBe(0);
    expect(webFetchFactoryCalls).toBe(0);
    expect(calls[0]?.tools.map((t) => t.name)).not.toContain('web_fetch');
    expect(stdout).toContain('Default tools only.');
  });

  it('registers web_fetch with --web-fetch, shows full URL in confirm card, and executes offline transport', async () => {
    const cwd = createTempDir();
    const longUrl =
      'https://docs.example.com/reference/v2/modules/typescript-esm-guide/sections/' +
      'configuration-and-troubleshooting/details?tab=node24&filter=strict-mode-1234567890-tail';
    expect(longUrl.length).toBeGreaterThan(150);

    const { client, calls } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'web_fetch',
            args: { url: longUrl, maxChars: 500 },
          },
        ],
        usage: { promptTokens: 50, candidatesTokens: 15, totalTokens: 65 },
      },
      {
        text: 'Fetched documentation summary.',
        functionCalls: [],
        usage: { promptTokens: 90, candidatesTokens: 25, totalTokens: 115 },
      },
    ]);

    const fetchedUrls: string[] = [];
    const mockTransport: WebFetchTransport = {
      async fetch(params) {
        fetchedUrls.push(params.url);
        return {
          finalUrl: params.url,
          status: 200,
          contentType: 'text/html',
          body: '<h1>Guide</h1><p>Use ESM .js extensions.</p>',
          truncatedBytes: false,
        };
      },
    };

    const prompts: string[] = [];
    let stdout = '';
    const code = await runCli(['--web-fetch', '-p', 'read docs'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      columns: 240,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      createWebFetchTransport: () => mockTransport,
      promptLine: async (prompt) => {
        prompts.push(prompt);
        return 'y';
      },
    });

    expect(code).toBe(0);
    expect(calls[0]?.tools.map((t) => t.name)).toContain('web_fetch');
    expect(prompts).toEqual(['[confirm] Approve web_fetch? [y/N]: ']);
    expect(stdout).toContain('| ! CONFIRM: web_fetch');
    const confirmUrlText = stdout
      .split('\n')
      .filter((line) => line.startsWith('| url:') || line.startsWith('|          '))
      .map((line) => line.replace(/^\| (?:url:\s+| {9})/, ''))
      .join('');
    expect(confirmUrlText).toBe(longUrl);
    expect(stdout).toContain('| maxChars: 500');
    expect(fetchedUrls).toEqual([longUrl]);
    expect(stdout).toContain('[tool] web_fetch -> ok:');
    expect(stdout).toContain('Fetched documentation summary.');
  });

  it('blocks web_fetch in --mode readonly --web-fetch even with --yes', async () => {
    const cwd = createTempDir();
    let fetchCalls = 0;
    const { client, calls } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'web_fetch',
            args: { url: 'https://example.com/' },
          },
        ],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Web fetch is disabled in readonly mode.',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 10, totalTokens: 70 },
      },
    ]);

    let stdout = '';
    let stderr = '';
    const code = await runCli(
      ['--mode', 'readonly', '--web-fetch', '--yes', '-p', 'fetch page'],
      {
        env: { GEMINI_API_KEY: 'test-key' },
        cwd,
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
        createLlmClient: () => client,
        createWebFetchTransport: () => ({
          async fetch() {
            fetchCalls++;
            return {
              finalUrl: 'https://example.com/',
              status: 200,
              contentType: 'text/plain',
              body: 'never',
              truncatedBytes: false,
            };
          },
        }),
      },
    );

    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(fetchCalls).toBe(0);
    expect(calls[0]?.tools.map((t) => t.name)).toEqual([
      'list_files',
      'read_file',
      'grep',
      'glob',
    ]);
    expect(stdout).toContain(
      '[tool] web_fetch -> error: Error: Tool "web_fetch" (capability: network) is disabled in "readonly" mode.',
    );
    expect(stdout).toContain('Web fetch is disabled in readonly mode.');
  });

  it('fails closed on non-TTY piped confirmation for web_fetch without -y', async () => {
    const cwd = createTempDir();
    let fetchCalls = 0;
    const { client } = createMockLlm([
      {
        text: '',
        functionCalls: [
          {
            type: 'function_call',
            name: 'web_fetch',
            args: { url: 'https://example.com/' },
          },
        ],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Cannot fetch without confirmation in non-TTY mode.',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 10, totalTokens: 70 },
      },
    ]);

    let stdout = '';
    let stderr = '';
    const code = await runCli(['--web-fetch', '-p', 'fetch piped'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdinIsTTY: false,
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      readStdin: async () => ({
        text: 'stdin payload',
        bytesTruncated: false,
      }),
      createLlmClient: () => client,
      createWebFetchTransport: () => ({
        async fetch() {
          fetchCalls++;
          return {
            finalUrl: 'https://example.com/',
            status: 200,
            contentType: 'text/plain',
            body: 'never',
            truncatedBytes: false,
          };
        },
      }),
    });

    expect(code).toBe(0);
    expect(fetchCalls).toBe(0);
    expect(stdout).not.toContain('CONFIRM:');
    expect(stdout).toContain('[tool] web_fetch -> error: User denied');
    expect(stdout).toContain('Cannot fetch without confirmation in non-TTY mode.');
    expect(stderr).toContain('Tool "web_fetch" requires confirmation');
    expect(stderr).toContain('-y/--yes');
  });
});

describe('askReadlineQuestion', () => {
  it('returns null immediately on a pre-aborted signal without calling iface.question or attaching listeners', async () => {
    const controller = new AbortController();
    controller.abort();

    let questionCalls = 0;
    let onceCalls = 0;
    let offCalls = 0;
    const mockIface: QuestionReadlineInterface = {
      question() {
        questionCalls++;
      },
      once() {
        onceCalls++;
      },
      off() {
        offCalls++;
      },
    };

    let abortListenerAdded = false;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    controller.signal.addEventListener = (...args: Parameters<AbortSignal['addEventListener']>) => {
      abortListenerAdded = true;
      return origAdd(...args);
    };

    const answer = await askReadlineQuestion(mockIface, 'takt> ', controller.signal);

    expect(answer).toBeNull();
    expect(questionCalls).toBe(0);
    expect(onceCalls).toBe(0);
    expect(offCalls).toBe(0);
    expect(abortListenerAdded).toBe(false);
  });

  it('passes { signal } to iface.question and removes close and abort listeners after answering', async () => {
    const controller = new AbortController();
    const emitter = new EventEmitter();
    let capturedOptions: { signal?: AbortSignal } | undefined;
    let abortAdds = 0;
    let abortRemoves = 0;

    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = (...args: Parameters<AbortSignal['addEventListener']>) => {
      abortAdds++;
      return origAdd(...args);
    };
    controller.signal.removeEventListener = (
      ...args: Parameters<AbortSignal['removeEventListener']>
    ) => {
      abortRemoves++;
      return origRemove(...args);
    };

    const mockIface: QuestionReadlineInterface = {
      question(_query, options, cb) {
        capturedOptions = options;
        queueMicrotask(() => cb('yes'));
      },
      once(event, listener) {
        emitter.once(event, listener);
      },
      off(event, listener) {
        emitter.off(event, listener);
      },
    };

    const answer = await askReadlineQuestion(mockIface, 'Approve? ', controller.signal);

    expect(answer).toBe('yes');
    expect(capturedOptions).toEqual({ signal: controller.signal });
    expect(emitter.listenerCount('close')).toBe(0);
    expect(abortAdds).toBe(1);
    expect(abortRemoves).toBe(1);
  });

  it('cancels real readline.Interface.question via { signal } cleanly with no callback collision on next question', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const rl = readline.createInterface({ input, output });

    try {
      const baselineCloseListeners = rl.listenerCount('close');
      const controller = new AbortController();
      const firstPromise = askReadlineQuestion(rl, 'Confirm? ', controller.signal);
      controller.abort();
      const firstAnswer = await firstPromise;
      expect(firstAnswer).toBeNull();
      expect(rl.listenerCount('close')).toBe(baselineCloseListeners);

      const secondPromise = askReadlineQuestion(rl, 'takt> ');
      input.write('next command\n');
      const secondAnswer = await secondPromise;
      expect(secondAnswer).toBe('next command');
      expect(rl.listenerCount('close')).toBe(baselineCloseListeners);
    } finally {
      rl.close();
      input.end();
      output.end();
    }
  });

  it('cleans up abort listener when readline interface closes mid-question', async () => {
    const controller = new AbortController();
    const emitter = new EventEmitter();
    let abortRemoves = 0;
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.removeEventListener = (
      ...args: Parameters<AbortSignal['removeEventListener']>
    ) => {
      abortRemoves++;
      return origRemove(...args);
    };

    const mockIface: QuestionReadlineInterface = {
      question() {
        queueMicrotask(() => emitter.emit('close'));
      },
      once(event, listener) {
        emitter.once(event, listener);
      },
      off(event, listener) {
        emitter.off(event, listener);
      },
    };

    const answer = await askReadlineQuestion(mockIface, 'takt> ', controller.signal);

    expect(answer).toBeNull();
    expect(emitter.listenerCount('close')).toBe(0);
    expect(abortRemoves).toBe(1);
  });
});

describe('runCli streaming, sanitizer, spinner coordination, and SIGINT', () => {
  it('sanitizes split escapes and CRLF on TTY stream, stops spinner on first delta, and suppresses duplicate final answer', async () => {
    const cwd = createTempDir();
    const events: string[] = [];

    const streamingClient: LlmClient = {
      async generate(params: LlmGenerateParams): Promise<LlmResponse> {
        params.onTextDelta?.('Hel\x1b');
        params.onTextDelta?.('[31mlo\r');
        params.onTextDelta?.('\n\x9b2Jworld\r');
        return {
          text: 'Hel\x1b[31mlo\r\n\x9b2Jworld\r',
          functionCalls: [],
          usage: { promptTokens: 50, candidatesTokens: 20, totalTokens: 70 },
        };
      },
    };

    let stdout = '';
    let stderr = '';
    const code = await runCli(['-p', 'hi'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      isTTY: true,
      stderrIsTTY: true,
      stdout: (s) => {
        events.push(`out:${JSON.stringify(s)}`);
        stdout += s;
      },
      stderr: (s) => {
        events.push(`err:${JSON.stringify(s)}`);
        stderr += s;
      },
      createLlmClient: () => streamingClient,
    });

    expect(code).toBe(0);
    // Spinner rendered on stderr before first delta, then cleared immediately before streamed text
    const firstSpinnerIdx = events.findIndex((e) => e.includes('Thinking...'));
    const clearLineIdx = events.findIndex((e) => e === 'err:"\\r\\u001b[2K"');
    const firstTextIdx = events.findIndex((e) => e === 'out:"Hel"');
    expect(firstSpinnerIdx).toBeGreaterThanOrEqual(0);
    expect(clearLineIdx).toBeGreaterThan(firstSpinnerIdx);
    expect(firstTextIdx).toBeGreaterThan(clearLineIdx);
    expect(stderr.endsWith('\r\x1b[2K')).toBe(true);

    // Streamed content is sanitized, flushed trailing \r -> \n without duplicating answer
    expect(stdout).toContain('Hello\nworld\n');
    expect(stdout.match(/Hello/g)?.length).toBe(1);
    expect(stdout).not.toContain('\x1b[31m');
    expect(stdout).not.toContain('\x9b2J');
    expect(stdout).not.toContain('\r');
    // Footer starts cleanly on the line after world\n (no extra blank line)
    expect(stdout).not.toContain('world\n\n');
  });

  it('passes streamed text through cleanly in non-TTY piped (-p) mode without duplicating result.answer', async () => {
    const cwd = createTempDir();
    const streamingClient: LlmClient = {
      async generate(params: LlmGenerateParams): Promise<LlmResponse> {
        params.onTextDelta?.('chunk1 ');
        params.onTextDelta?.('\x1b[32mgreen\x1b[0m');
        return {
          text: 'chunk1 \x1b[32mgreen\x1b[0m',
          functionCalls: [],
          usage: { promptTokens: 30, candidatesTokens: 10, totalTokens: 40 },
        };
      },
    };

    let stdout = '';
    const code = await runCli(['-p', 'hi'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      isTTY: false,
      stderrIsTTY: false,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => streamingClient,
    });

    expect(code).toBe(0);
    // Piped non-TTY mode preserves streamed text verbatim, adds single trailing \n before footer, and suppresses duplicate answer
    expect(stdout).toBe(
      'chunk1 \x1b[32mgreen\x1b[0m\n[tokens: in=30, out=10, session=40 / 50000 (0%) | steps: 1/10]\n',
    );
  });

  it('emits a single newline before tool calls only when streamed text lacks trailing newline and resets stepStreamedText per step', async () => {
    const cwd = createTempDir();
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'alpha', 'utf8');

    let step = 0;
    const client: LlmClient = {
      async generate(params: LlmGenerateParams): Promise<LlmResponse> {
        step++;
        if (step === 1) {
          // Streams text WITHOUT trailing \n before a tool call
          params.onTextDelta?.('Let me read a.txt');
          return {
            text: 'Let me read a.txt',
            functionCalls: [
              {
                type: 'function_call',
                name: 'read_file',
                args: { path: 'a.txt' },
              },
            ],
            usage: { promptTokens: 30, candidatesTokens: 10, totalTokens: 40 },
          };
        }
        if (step === 2) {
          // Streams text WITH trailing \n before a second tool call
          params.onTextDelta?.('Reading again\n');
          return {
            text: 'Reading again\n',
            functionCalls: [
              {
                type: 'function_call',
                name: 'read_file',
                args: { path: 'a.txt' },
              },
            ],
            usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
          };
        }
        // Step 3 does NOT stream via onTextDelta -> result.answer must NOT be suppressed
        return {
          text: 'Final non-streamed answer.',
          functionCalls: [],
          usage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
        };
      },
    };

    let stdout = '';
    const code = await runCli(['-p', 'read a.txt'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      isTTY: false,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
    });

    expect(code).toBe(0);
    // Single \n injected after step 1 text before [tool]
    expect(stdout).toContain('Let me read a.txt\n[tool] read_file(');
    // No extra blank line after step 2 text that already ended in \n
    expect(stdout).toContain('Reading again\n[tool] read_file(');
    expect(stdout).not.toContain('Reading again\n\n[tool]');
    // Step 3 answer printed because stepStreamedText reset on step 3 onLlmStart
    expect(stdout).toContain('Final non-streamed answer.\n');
  });

  it('returns exit code 130 when -p one-shot mode is aborted by SIGINT and flushes partial stream', async () => {
    const cwd = createTempDir();
    const sigint = new EventEmitter();

    const abortableClient: LlmClient = {
      async generate(params: LlmGenerateParams): Promise<LlmResponse> {
        params.onTextDelta?.('Partial output');
        return new Promise<LlmResponse>((_resolve, reject) => {
          const onAbort = () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (params.signal?.aborted) {
            onAbort();
            return;
          }
          params.signal?.addEventListener('abort', onAbort, { once: true });
          queueMicrotask(() => {
            sigint.emit('SIGINT');
          });
        });
      },
    };

    let stdout = '';
    const code = await runCli(['-p', 'long task'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      isTTY: false,
      sigint,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => abortableClient,
    });

    expect(code).toBe(130);
    expect(sigint.listenerCount('SIGINT')).toBe(0);
    // Single \n emitted after partial stream before unsuppressed "Turn cancelled."
    expect(stdout).toContain('Partial output\nTurn cancelled.\n');
    expect(stdout).toContain('| cancelled]');
  });

  it('aborts an active REPL turn on SIGINT without exiting REPL, then exits 0 on idle SIGINT', async () => {
    const cwd = createTempDir();
    const sigint = new EventEmitter();
    let callCount = 0;

    const client: LlmClient = {
      async generate(params: LlmGenerateParams): Promise<LlmResponse> {
        callCount++;
        if (callCount === 1) {
          params.onTextDelta?.('Working...');
          return new Promise<LlmResponse>((_resolve, reject) => {
            params.signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true },
            );
            queueMicrotask(() => {
              sigint.emit('SIGINT');
            });
          });
        }
        return {
          text: 'Recovered reply.',
          functionCalls: [],
          usage: { promptTokens: 20, candidatesTokens: 10, totalTokens: 30 },
        };
      },
    };

    let promptIndex = 0;
    let stdout = '';
    const code = await runCli([], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      isTTY: false,
      sigint,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      promptLine: (_prompt, signal) => {
        promptIndex++;
        if (promptIndex === 1) {
          return Promise.resolve('first task');
        }
        if (promptIndex === 2) {
          return Promise.resolve('second task');
        }
        // Prompt #3: idle at REPL prompt -> emit SIGINT to exit cleanly with code 0
        return new Promise<string | null>((resolve) => {
          signal?.addEventListener('abort', () => resolve(null), { once: true });
          queueMicrotask(() => {
            sigint.emit('SIGINT');
          });
        });
      },
    });

    expect(code).toBe(0);
    expect(callCount).toBe(2);
    expect(promptIndex).toBe(3);
    expect(sigint.listenerCount('SIGINT')).toBe(0);
    expect(stdout).toContain('Working...\nTurn cancelled.\n');
    expect(stdout).toContain('Recovered reply.\n');
  });

  it('aborts a pending confirmation prompt on SIGINT in REPL without executing the tool or printing User denied', async () => {
    const cwd = createTempDir();
    const sigint = new EventEmitter();
    let callCount = 0;

    const client: LlmClient = {
      async generate(): Promise<LlmResponse> {
        callCount++;
        if (callCount === 1) {
          return {
            text: '',
            functionCalls: [
              {
                type: 'function_call',
                name: 'write_file',
                args: { path: 'should-not-exist.txt', content: 'nope' },
              },
            ],
            usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
          };
        }
        return {
          text: 'Still in REPL.',
          functionCalls: [],
          usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
        };
      },
    };

    const promptsSeen: string[] = [];
    let stdout = '';
    const code = await runCli([], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      isTTY: false,
      sigint,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      promptLine: (prompt, signal) => {
        promptsSeen.push(prompt);
        if (prompt.includes('Approve write_file')) {
          return new Promise<string | null>((resolve) => {
            signal?.addEventListener('abort', () => resolve(null), {
              once: true,
            });
            queueMicrotask(() => {
              sigint.emit('SIGINT');
            });
          });
        }
        if (promptsSeen.length === 1) {
          return Promise.resolve('write file please');
        }
        if (promptsSeen.length === 3) {
          return Promise.resolve('next question');
        }
        return Promise.resolve('/exit');
      },
    });

    expect(code).toBe(0);
    expect(sigint.listenerCount('SIGINT')).toBe(0);
    expect(fs.existsSync(path.join(cwd, 'should-not-exist.txt'))).toBe(false);
    expect(stdout).not.toContain('User denied');
    expect(stdout).toContain('Turn cancelled.\n');
    expect(stdout).toContain('Still in REPL.\n');
  });

  it('aborts /compact on SIGINT in REPL, preserves history, and stays in REPL', async () => {
    const cwd = createTempDir();
    const sigint = new EventEmitter();
    let callCount = 0;

    const client: LlmClient = {
      async generate(params: LlmGenerateParams): Promise<LlmResponse> {
        callCount++;
        if (callCount === 1) {
          return {
            text: 'First reply stored in history.',
            functionCalls: [],
            usage: { promptTokens: 30, candidatesTokens: 10, totalTokens: 40 },
          };
        }
        if (callCount === 2) {
          // Compaction LLM call aborted by SIGINT
          return new Promise<LlmResponse>((_resolve, reject) => {
            params.signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true },
            );
            queueMicrotask(() => {
              sigint.emit('SIGINT');
            });
          });
        }
        // Subsequent turn should still see original history (not compacted/wiped)
        expect(params.contents.length).toBe(3);
        return {
          text: 'History intact.',
          functionCalls: [],
          usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
        };
      },
    };

    const inputs = ['hello', '/compact', 'follow up', '/exit'];
    let idx = 0;
    let stdout = '';
    const code = await runCli([], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      isTTY: false,
      sigint,
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
      createLlmClient: () => client,
      promptLine: async () => inputs[idx++] ?? null,
    });

    expect(code).toBe(0);
    expect(callCount).toBe(3);
    expect(sigint.listenerCount('SIGINT')).toBe(0);
    expect(stdout).toContain('Compaction cancelled.\n');
    expect(stdout).toContain('History intact.\n');
  });

  it('handles case aborted directly in handleSlashCommand(/compact) with AbortSignal', async () => {
    const cwd = createTempDir();
    const { client } = createMockLlm([
      {
        text: 'initial',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
    ]);
    const registry = new ToolRegistry(createDefaultTools());
    const tracker = new TokenTracker(1000);
    const loop = new AgentLoop({
      llm: client,
      registry,
      tracker,
      workspaceRoot: cwd,
      maxSteps: 5,
      confirm: async () => true,
    });
    await loop.runTurn('hi');

    const controller = new AbortController();
    controller.abort();
    const output: string[] = [];

    const outcome = await handleSlashCommand('/compact', {
      loop,
      tracker,
      write: (s) => output.push(s),
      signal: controller.signal,
    });

    expect(outcome).toBe('handled');
    expect(output.join('')).toBe('Compaction cancelled.\n');
    expect(loop.history).toHaveLength(2);
  });

  it('registers and always removes the default process SIGINT listener in finally', async () => {
    const cwd = createTempDir();
    const baseline = process.listenerCount('SIGINT');
    let duringRun = -1;

    const code = await runCli(['-p', 'hello'], {
      env: { GEMINI_API_KEY: 'test-key' },
      cwd,
      stdout: () => {},
      stderr: () => {},
      createLlmClient: () => ({
        async generate(): Promise<LlmResponse> {
          duringRun = process.listenerCount('SIGINT');
          throw new Error('boom');
        },
      }),
    });

    expect(code).toBe(1);
    expect(duringRun).toBe(baseline + 1);
    expect(process.listenerCount('SIGINT')).toBe(baseline);
  });
});
