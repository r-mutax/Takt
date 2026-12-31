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
import { AgentLoop } from '../src/core/agent-loop.js';
import {
  MAX_SESSION_BYTES,
  saveSession,
  WARN_SESSION_BYTES,
  type SessionSnapshot,
} from '../src/core/session-store.js';
import { TokenTracker } from '../src/core/token-tracker.js';
import { createDefaultTools, ToolRegistry } from '../src/tools/index.js';
import type {
  ConversationMessage,
  LlmClient,
  LlmGenerateParams,
  LlmResponse,
} from '../src/types.js';

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/;
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-cli-session-test-'));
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

function makeSimpleHistory(
  userText = 'hello',
  modelText = 'hi there',
): ConversationMessage[] {
  return [
    { role: 'user', parts: [{ type: 'text', text: userText }] },
    { role: 'model', parts: [{ type: 'text', text: modelText }] },
  ];
}

function makeToolHistory(): ConversationMessage[] {
  return [
    { role: 'user', parts: [{ type: 'text', text: 'read package.json' }] },
    {
      role: 'model',
      parts: [
        {
          type: 'function_call',
          name: 'read_file',
          args: { path: 'package.json' },
        },
      ],
    },
    {
      role: 'user',
      parts: [
        {
          type: 'function_response',
          name: 'read_file',
          response: { ok: true, output: '{"name":"takt"}' },
        },
      ],
    },
    { role: 'model', parts: [{ type: 'text', text: 'It is named takt.' }] },
  ];
}

function setupSlashContext(options: {
  budget?: number;
  model?: string;
  autoApprove?: boolean;
  history?: ConversationMessage[];
  responses?: LlmResponse[];
} = {}) {
  const workspaceRoot = createTempDir();
  const { client, calls } = createMockLlm(
    options.responses ?? [
      {
        text: 'ok',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
    ],
  );
  const registry = new ToolRegistry(createDefaultTools());
  const tracker = new TokenTracker(options.budget ?? 10000);
  const loop = new AgentLoop({
    llm: client,
    registry,
    tracker,
    workspaceRoot,
    maxSteps: 5,
    confirm: async () => true,
  });
  if (options.history) {
    loop.restoreHistory(options.history);
  }
  const output: string[] = [];
  const errOutput: string[] = [];

  return {
    workspaceRoot,
    loop,
    tracker,
    registry,
    calls,
    output,
    errOutput,
    deps: {
      loop,
      tracker,
      registry,
      workspaceRoot,
      model: options.model ?? 'gemini-2.5-flash',
      autoApprove: options.autoApprove ?? false,
      write: (s: string) => output.push(s),
      writeErr: (s: string) => errOutput.push(s),
    },
  };
}

describe('CLI session help & slash completion', () => {
  it('registers /save and /load in SLASH_COMMANDS, completer, --help, and /help', async () => {
    expect(SLASH_COMMANDS).toContain('/save');
    expect(SLASH_COMMANDS).toContain('/load');
    expect(slashCompleter('/sa')).toEqual([['/save'], '/sa']);
    expect(slashCompleter('/l')).toEqual([['/load'], '/l']);

    const help = formatHelpText();
    expect(help).toContain('--resume <name>');
    expect(help).toContain('/save [name] [--force]');
    expect(help).toContain('/load [name]');

    const { deps, output } = setupSlashContext();
    const outcome = await handleSlashCommand('/help', deps);
    expect(outcome).toBe('handled');
    const replHelp = output.join('');
    expect(replHelp).toContain('/save [name] [--force]');
    expect(replHelp).toContain('/load [name]');
  });

  it('guards leading-space escapes and typo commands for /save and /load without LLM calls', async () => {
    const { deps, output, calls } = setupSlashContext();

    expect(await handleSlashCommand(' /save foo', deps)).toBe('not_command');
    expect(await handleSlashCommand(' /load foo', deps)).toBe('not_command');

    expect(await handleSlashCommand('/sav', deps)).toBe('handled');
    expect(output.join('')).toContain('Try: /save');

    output.length = 0;
    expect(await handleSlashCommand('/loa', deps)).toBe('handled');
    expect(output.join('')).toContain('Try: /load');
    expect(calls).toHaveLength(0);
  });
});

describe('/save command', () => {
  it('rejects empty history without creating session files', async () => {
    const { workspaceRoot, deps, errOutput } = setupSlashContext();

    const outcome = await handleSlashCommand('/save', deps);

    expect(outcome).toBe('handled');
    expect(errOutput.join('')).toContain('empty conversation history');
    expect(fs.existsSync(path.join(workspaceRoot, '.takt', 'sessions'))).toBe(
      false,
    );
  });

  it('defaults name to latest, rejects overwrite without --force, and overwrites with --force', async () => {
    const { workspaceRoot, loop, tracker, deps, output, errOutput } =
      setupSlashContext({
        history: makeSimpleHistory('first question', 'first answer'),
      });
    tracker.record({ promptTokens: 20, candidatesTokens: 10, totalTokens: 30 });

    // Default 'latest'
    expect(await handleSlashCommand('/save', deps)).toBe('handled');
    expect(output.join('')).toContain('Saved session "latest" (2 messages');
    const latestPath = path.join(
      workspaceRoot,
      '.takt',
      'sessions',
      'latest.json',
    );
    expect(fs.existsSync(latestPath)).toBe(true);

    // Reject overwrite without --force
    loop.restoreHistory(makeSimpleHistory('second question', 'second answer'));
    errOutput.length = 0;
    expect(await handleSlashCommand('/save', deps)).toBe('handled');
    expect(errOutput.join('')).toContain('already exists');
    expect(errOutput.join('')).toContain('--force');

    const preserved = JSON.parse(
      fs.readFileSync(latestPath, 'utf8'),
    ) as SessionSnapshot;
    expect(preserved.history[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'first question',
    });

    // Overwrite with --force (both flag-only for latest and named orders)
    output.length = 0;
    errOutput.length = 0;
    expect(await handleSlashCommand('/save --force', deps)).toBe('handled');
    expect(errOutput).toHaveLength(0);
    expect(output.join('')).toContain('Saved session "latest"');

    const overwritten = JSON.parse(
      fs.readFileSync(latestPath, 'utf8'),
    ) as SessionSnapshot;
    expect(overwritten.history[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'second question',
    });

    // Supports '--force <name>' order as well as '<name> --force'
    output.length = 0;
    expect(await handleSlashCommand('/save --force custom', deps)).toBe(
      'handled',
    );
    expect(output.join('')).toContain('Saved session "custom"');
    expect(
      fs.existsSync(
        path.join(workspaceRoot, '.takt', 'sessions', 'custom.json'),
      ),
    ).toBe(true);
  });

  it('warns recommending /compact when size > 64 KiB or history contains tool parts', async () => {
    // > 64 KiB text-only history
    const largeText = 'a'.repeat(WARN_SESSION_BYTES + 1024);
    const largeCtx = setupSlashContext({
      history: makeSimpleHistory('big input', largeText),
    });
    await handleSlashCommand('/save big-text', largeCtx.deps);
    const bigOut = largeCtx.output.join('');
    expect(bigOut).toContain('Saved session "big-text"');
    expect(bigOut).toContain('Warning:');
    expect(bigOut).toContain('64 KiB');
    expect(bigOut).toContain('/compact');

    // Tool-parts history under 64 KiB
    const toolCtx = setupSlashContext({
      history: makeToolHistory(),
    });
    await handleSlashCommand('/save with-tools', toolCtx.deps);
    const toolOut = toolCtx.output.join('');
    expect(toolOut).toContain('Saved session "with-tools"');
    expect(toolOut).toContain('Warning:');
    expect(toolOut).toContain('raw tool call/response parts');
    expect(toolOut).toContain('/compact');
  });

  it('refuses saves exceeding 256 KiB and invalid CLI flags/names', async () => {
    const hugeText = 'b'.repeat(MAX_SESSION_BYTES + 1024);
    const { workspaceRoot, deps, errOutput } = setupSlashContext({
      history: makeSimpleHistory('huge', hugeText),
    });

    await handleSlashCommand('/save too-big', deps);
    expect(errOutput.join('')).toContain(String(MAX_SESSION_BYTES));
    expect(errOutput.join('')).toContain('/compact');
    expect(
      fs.existsSync(
        path.join(workspaceRoot, '.takt', 'sessions', 'too-big.json'),
      ),
    ).toBe(false);

    errOutput.length = 0;
    await handleSlashCommand('/save ../evil', deps);
    expect(errOutput.join('')).toContain('Invalid session name');

    errOutput.length = 0;
    await handleSlashCommand('/save --bogus', deps);
    expect(errOutput.join('')).toContain('Unknown option');
  });
});

describe('/load command', () => {
  it('lists saved sessions when called with no argument', async () => {
    const { workspaceRoot, deps, output } = setupSlashContext();

    await handleSlashCommand('/load', deps);
    expect(output.join('')).toContain('No saved sessions found.');

    saveSession({
      workspaceRoot,
      name: 'beta',
      model: 'gemini-2.5-flash',
      history: makeSimpleHistory('b1', 'b2'),
      usage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
    });
    saveSession({
      workspaceRoot,
      name: 'alpha',
      model: 'gemini-2.5-flash',
      history: makeSimpleHistory('a1', 'a2'),
      usage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
    });

    output.length = 0;
    await handleSlashCommand('/load', deps);
    const listText = output.join('');
    expect(listText).toContain('Saved sessions:');
    expect(listText.indexOf('alpha')).toBeLessThan(listText.indexOf('beta'));
  });

  it('restores history without mutating TokenTracker, sanitizes metadata, and emits budget & -y warnings', async () => {
    const workspaceRoot = createTempDir();
    // Create a session whose size makes Math.ceil(bytes / 4) > 50% of budget=1000 (> 500 tokens => > 2000 bytes)
    const mediumBody = 'm'.repeat(2400);
    const saved = saveSession({
      workspaceRoot,
      name: 'tool-heavy',
      model: 'gemini-2.5-pro\x1b[31mFAKE\x1b[0m',
      history: [
        { role: 'user', parts: [{ type: 'text', text: 'check file' }] },
        {
          role: 'model',
          parts: [
            {
              type: 'function_call',
              name: 'read_file',
              args: { path: 'README.md' },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              type: 'function_response',
              name: 'read_file',
              response: { ok: true, output: mediumBody },
            },
          ],
        },
        { role: 'model', parts: [{ type: 'text', text: 'done' }] },
      ],
      usage: { promptTokens: 320, candidatesTokens: 80, totalTokens: 400 },
      savedAt: '2026-12-30T12:00:00.000Z',
    });

    // Inject malicious terminal escapes in model & workspaceName on disk while keeping schema valid
    const rawSnapshot = JSON.parse(
      fs.readFileSync(saved.path, 'utf8'),
    ) as SessionSnapshot;
    rawSnapshot.model = 'gemini-2.5-pro\x1b[31mFAKE\x1b]0;spoof\x07\x1b[0m';
    rawSnapshot.workspaceName = 'other-repo\x1b[2J\r\nSPOOF';
    fs.writeFileSync(saved.path, `${JSON.stringify(rawSnapshot)}\n`, 'utf8');
    const actualBytes = fs.statSync(saved.path).size;
    const expectedEstTokens = Math.ceil(actualBytes / 4);

    const { client } = createMockLlm([]);
    const registry = new ToolRegistry(createDefaultTools());
    const tracker = new TokenTracker(1000);
    tracker.record({ promptTokens: 15, candidatesTokens: 5, totalTokens: 20 });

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

    const outcome = await handleSlashCommand('/load tool-heavy', {
      loop,
      tracker,
      registry,
      workspaceRoot,
      model: 'gemini-2.5-flash',
      autoApprove: true,
      write: (s) => output.push(s),
      writeErr: (s) => errOutput.push(s),
    });

    expect(outcome).toBe('handled');
    expect(errOutput).toHaveLength(0);
    expect(loop.history).toHaveLength(4);

    // TokenTracker must remain completely unchanged by /load
    expect(tracker.cumulative).toEqual({
      promptTokens: 15,
      candidatesTokens: 5,
      totalTokens: 20,
    });
    expect(tracker.lastTurn).toEqual({
      promptTokens: 15,
      candidatesTokens: 5,
      totalTokens: 20,
    });

    const text = output.join('');
    expect(text).not.toMatch(ANSI_ESCAPE_RE);
    expect(text).not.toContain('\x07');
    expect(text).toContain('Loaded session "tool-heavy" (4 messages');
    expect(text).toContain(`~${expectedEstTokens} est. prompt tokens`);
    expect(text).toContain('savedAt: 2026-12-30T12:00:00.000Z');
    expect(text).toContain('model: gemini-2.5-proFAKE');
    expect(text).toContain('workspace: other-repo SPOOF');
    expect(text).toContain('saved usage: in=320, out=80, total=400');
    expect(text).toContain('exceed 50% of token budget (1000)');
    expect(text).toContain('/compact');
    expect(text).toContain('-y/--yes auto-approve is enabled');
  });

  it('preserves existing history when /load fails and omits -y warning when autoApprove is false', async () => {
    const { workspaceRoot, loop, deps, output, errOutput } = setupSlashContext({
      budget: 100000,
      autoApprove: false,
      history: makeSimpleHistory('keep me', 'still here'),
    });

    await handleSlashCommand('/load missing-session', deps);
    expect(errOutput.join('')).toContain('not found');
    expect(loop.history).toHaveLength(2);
    expect(loop.history[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'keep me',
    });

    saveSession({
      workspaceRoot,
      name: 'tools-small',
      model: 'gemini-2.5-flash',
      history: makeToolHistory(),
      usage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
    });

    output.length = 0;
    errOutput.length = 0;
    await handleSlashCommand('/load tools-small', deps);
    const outText = output.join('');
    expect(errOutput).toHaveLength(0);
    expect(outText).toContain('Loaded session "tools-small"');
    expect(outText).not.toContain('-y/--yes');
    expect(outText).not.toContain('exceed 50% of token budget');
  });
});

describe('CLI --resume startup integration', () => {
  it('restores saved history before the first turn in -p one-shot mode', async () => {
    const workspaceRoot = createTempDir();
    saveSession({
      workspaceRoot,
      name: 'work',
      model: 'gemini-2.5-flash',
      history: makeSimpleHistory('previous goal', 'previous decision'),
      usage: { promptTokens: 100, candidatesTokens: 50, totalTokens: 150 },
    });

    const { client, calls } = createMockLlm([
      {
        text: 'Continuing from previous decision.',
        functionCalls: [],
        usage: { promptTokens: 30, candidatesTokens: 12, totalTokens: 42 },
      },
    ]);

    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runCli(['--resume', 'work', '-p', 'what is next?'], {
      cwd: workspaceRoot,
      env: { GEMINI_API_KEY: 'test-key' },
      stdout: (s) => stdout.push(s),
      stderr: (s) => stderr.push(s),
      createLlmClient: () => client,
    });

    expect(code).toBe(0);
    expect(stderr).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.contents.map((m) => m.role)).toEqual([
      'user',
      'model',
      'user',
    ]);
    expect(calls[0]?.contents[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'previous goal',
    });
    expect(calls[0]?.contents[2]?.parts[0]).toEqual({
      type: 'text',
      text: 'what is next?',
    });

    const out = stdout.join('');
    expect(out).toContain('Loaded session "work"');
    expect(out).toContain('Continuing from previous decision.');
    // TokenTracker was NOT initialized with saved usage (150); session total is only the new turn (42)
    expect(out).toContain('session=42 / 50000');
  });

  it('restores saved history in REPL mode and supports /save + /load interactively', async () => {
    const workspaceRoot = createTempDir();
    saveSession({
      workspaceRoot,
      name: 'repl-seed',
      model: 'gemini-2.5-flash',
      history: makeToolHistory(),
      usage: { promptTokens: 50, candidatesTokens: 20, totalTokens: 70 },
    });

    const { client, calls } = createMockLlm([
      {
        text: 'Resumed answer.',
        functionCalls: [],
        usage: { promptTokens: 25, candidatesTokens: 8, totalTokens: 33 },
      },
    ]);

    const inputs = [
      'continue',
      '/save checkpoint',
      '/load',
      '/exit',
    ];
    let idx = 0;
    const stdout: string[] = [];
    const stderr: string[] = [];

    const code = await runCli(
      ['--resume=repl-seed', '-y', '--no-context'],
      {
        cwd: workspaceRoot,
        env: { GEMINI_API_KEY: 'test-key' },
        stdout: (s) => stdout.push(s),
        stderr: (s) => stderr.push(s),
        createLlmClient: () => client,
        promptLine: async () => inputs[idx++] ?? null,
      },
    );

    expect(code).toBe(0);
    expect(stderr).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.contents).toHaveLength(5);

    const out = stdout.join('');
    expect(out).toContain('Loaded session "repl-seed" (4 messages');
    expect(out).toContain('-y/--yes auto-approve is enabled');
    expect(out).toContain('Resumed answer.');
    expect(out).toContain('Saved session "checkpoint" (6 messages');
    expect(out).toContain('Saved sessions:');
    expect(out).toContain('checkpoint');
    expect(out).toContain('repl-seed');
  });

  it('exits with code 1 and 0 LLM calls when --resume fails in -p or REPL mode', async () => {
    const workspaceRoot = createTempDir();
    const { client, calls } = createMockLlm([]);
    let clientFactoryCalled = false;

    // Missing session in -p mode
    const stderr1: string[] = [];
    const code1 = await runCli(['--resume', 'does-not-exist', '-p', 'hi'], {
      cwd: workspaceRoot,
      env: { GEMINI_API_KEY: 'test-key' },
      stdout: () => {},
      stderr: (s) => stderr1.push(s),
      createLlmClient: () => {
        clientFactoryCalled = true;
        return client;
      },
    });

    expect(code1).toBe(1);
    expect(stderr1.join('')).toContain('not found');
    expect(clientFactoryCalled).toBe(false);
    expect(calls).toHaveLength(0);

    // Corrupted JSON session in REPL mode
    const sessionsDir = path.join(workspaceRoot, '.takt', 'sessions');
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(path.join(sessionsDir, 'broken.json'), '{bad json', 'utf8');

    const stderr2: string[] = [];
    const code2 = await runCli(['--resume', 'broken'], {
      cwd: workspaceRoot,
      env: { GEMINI_API_KEY: 'test-key' },
      stdout: () => {},
      stderr: (s) => stderr2.push(s),
      createLlmClient: () => {
        clientFactoryCalled = true;
        return client;
      },
      promptLine: async () => '/exit',
    });

    expect(code2).toBe(1);
    expect(stderr2.join('')).toContain('invalid JSON');
    expect(clientFactoryCalled).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
