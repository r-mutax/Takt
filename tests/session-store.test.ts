import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  listSessionNames,
  loadSession,
  MAX_HISTORY_MESSAGES,
  MAX_JSON_DEPTH,
  MAX_PARTS_PER_MESSAGE,
  MAX_SESSION_BYTES,
  resolveSessionPath,
  saveSession,
  validateSessionName,
  validateSessionSnapshot,
  WARN_SESSION_BYTES,
  type SessionSnapshot,
} from '../src/core/session-store.js';
import type { ConversationMessage, TokenUsage } from '../src/types.js';

const tempDirs: string[] = [];

function createTempDir(prefix = 'takt-session-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSampleHistory(includeTools = false): ConversationMessage[] {
  if (!includeTools) {
    return [
      { role: 'user', parts: [{ type: 'text', text: 'Hello Takt' }] },
      { role: 'model', parts: [{ type: 'text', text: 'Hello! How can I help?' }] },
    ];
  }
  return [
    { role: 'user', parts: [{ type: 'text', text: 'Read package.json' }] },
    {
      role: 'model',
      parts: [
        { type: 'text', text: 'Checking package.json.' },
        {
          type: 'function_call',
          name: 'read_file',
          args: { path: 'package.json', range: [1, 20] },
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
    { role: 'model', parts: [{ type: 'text', text: 'The package is takt.' }] },
  ];
}

function makeSampleUsage(): TokenUsage {
  return {
    promptTokens: 120,
    candidatesTokens: 45,
    totalTokens: 165,
  };
}

function makeSampleSnapshot(
  overrides: Partial<SessionSnapshot> = {},
): SessionSnapshot {
  return {
    version: 1,
    savedAt: '2026-12-30T12:00:00.000Z',
    model: 'gemini-2.5-flash',
    workspaceName: 'takt',
    history: makeSampleHistory(false),
    usage: makeSampleUsage(),
    ...overrides,
  };
}

function buildNestedObject(levels: number): Record<string, unknown> {
  let current: Record<string, unknown> = { leaf: true };
  for (let i = 1; i < levels; i++) {
    current = { next: current };
  }
  return current;
}

function tryCreateDirSymlink(target: string, linkPath: string): boolean {
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (process.platform === 'win32' && code === 'EPERM') {
      return false;
    }
    throw error;
  }
}

function tryCreateFileSymlink(target: string, linkPath: string): boolean {
  try {
    fs.symlinkSync(target, linkPath, 'file');
    return true;
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (process.platform === 'win32' && code === 'EPERM') {
      return false;
    }
    throw error;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('session-store constants', () => {
  it('exports the expected hard and soft limits', () => {
    expect(MAX_SESSION_BYTES).toBe(256 * 1024);
    expect(WARN_SESSION_BYTES).toBe(64 * 1024);
    expect(MAX_JSON_DEPTH).toBe(32);
    expect(MAX_HISTORY_MESSAGES).toBe(200);
    expect(MAX_PARTS_PER_MESSAGE).toBe(64);
  });
});

describe('validateSessionName', () => {
  it('accepts valid alphanumeric, dot, dash, and underscore names up to 64 chars', () => {
    const validNames = [
      'latest',
      'a',
      '0',
      'Session_1.2-beta',
      'env',
      'COM0',
      'COM10',
      'LPT0',
      'console',
      'null',
      'a'.repeat(64),
    ];
    for (const name of validNames) {
      expect(validateSessionName(name)).toBe(name);
    }
  });

  it('rejects malformed names, traversal attempts, leading punctuation, and > 64 chars', () => {
    const invalidNames = [
      '',
      '.',
      '..',
      '.hidden',
      '.env',
      '-flag',
      '_leading',
      'a'.repeat(65),
      '../escape',
      'foo/bar',
      'foo\\bar',
      'has space',
      'semi;colon',
      'colon:name',
      'null\0byte',
      ' leading',
      'trailing ',
    ];
    for (const name of invalidNames) {
      expect(() => validateSessionName(name)).toThrow();
    }
  });

  it('rejects Windows reserved device names including case-insensitive and dotted basenames', () => {
    const reserved = [
      'CON',
      'con',
      'PRN',
      'prn',
      'AUX',
      'NUL',
      'nul',
      'COM1',
      'com5',
      'COM9',
      'LPT1',
      'lpt7',
      'LPT9',
      'CON.txt',
      'nul.json',
      'Com1.backup',
      'lpt9.a.b',
    ];
    for (const name of reserved) {
      expect(() => validateSessionName(name)).toThrow(/reserved/i);
    }
  });
});

describe('resolveSessionPath', () => {
  it('resolves valid paths under <workspaceRoot>/.takt/sessions/<name>.json', () => {
    const workspace = createTempDir();
    const resolved = resolveSessionPath(workspace, 'latest');
    expect(resolved).toBe(
      path.resolve(workspace, '.takt', 'sessions', 'latest.json'),
    );
  });

  it('rejects symlinked .takt or .takt/sessions parent directories', () => {
    const workspace = createTempDir();
    const externalDir = createTempDir('takt-external-');
    const taktLink = path.join(workspace, '.takt');

    // Case 1: .takt is a symlink
    if (tryCreateDirSymlink(externalDir, taktLink)) {
      expect(() => resolveSessionPath(workspace, 'latest')).toThrow(/symlink/i);
    } else {
      fs.mkdirSync(taktLink);
      const realLstat = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(taktLink)) {
          return {
            isSymbolicLink: () => true,
            isDirectory: () => false,
            isFile: () => false,
          } as fs.Stats;
        }
        return realLstat(p, opts);
      });
      expect(() => resolveSessionPath(workspace, 'latest')).toThrow(/symlink/i);
      vi.restoreAllMocks();
    }

    // Case 2: .takt is a real dir, .takt/sessions is a symlink
    const workspace2 = createTempDir();
    fs.mkdirSync(path.join(workspace2, '.takt'));
    const sessionsLink = path.join(workspace2, '.takt', 'sessions');
    if (tryCreateDirSymlink(externalDir, sessionsLink)) {
      expect(() => resolveSessionPath(workspace2, 'latest')).toThrow(/symlink/i);
    } else {
      fs.mkdirSync(sessionsLink);
      const realLstat = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(sessionsLink)) {
          return {
            isSymbolicLink: () => true,
            isDirectory: () => false,
            isFile: () => false,
          } as fs.Stats;
        }
        return realLstat(p, opts);
      });
      expect(() => resolveSessionPath(workspace2, 'latest')).toThrow(/symlink/i);
      vi.restoreAllMocks();
    }
  });

  it('rejects non-directory files standing in place of .takt or .takt/sessions', () => {
    const workspace = createTempDir();
    fs.writeFileSync(path.join(workspace, '.takt'), 'not a dir', 'utf8');
    expect(() => resolveSessionPath(workspace, 'latest')).toThrow(/directory/i);

    const workspace2 = createTempDir();
    fs.mkdirSync(path.join(workspace2, '.takt'));
    fs.writeFileSync(
      path.join(workspace2, '.takt', 'sessions'),
      'not a dir',
      'utf8',
    );
    expect(() => resolveSessionPath(workspace2, 'latest')).toThrow(/directory/i);
  });
});

describe('validateSessionSnapshot', () => {
  it('validates a v1 snapshot and returns a deep clone isolated from input mutations', () => {
    const input = makeSampleSnapshot({ history: makeSampleHistory(true) });
    const validated = validateSessionSnapshot(input);

    expect(validated).toEqual(input);

    // Mutate input deeply and confirm clone isolation
    input.usage.totalTokens = 99999;
    const fcPart = input.history[1]?.parts[1];
    if (fcPart && fcPart.type === 'function_call') {
      (fcPart.args.range as number[]).push(999);
    }

    expect(validated.usage.totalTokens).toBe(165);
    const validatedFc = validated.history[1]?.parts[1];
    expect(validatedFc).toEqual({
      type: 'function_call',
      name: 'read_file',
      args: { path: 'package.json', range: [1, 20] },
    });
  });

  it('rejects wrong versions, unexpected secret/extra keys, and invalid metadata', () => {
    expect(() => validateSessionSnapshot(null)).toThrow();
    expect(() => validateSessionSnapshot([])).toThrow();
    expect(() =>
      validateSessionSnapshot({ ...makeSampleSnapshot(), version: 2 }),
    ).toThrow(/version/i);
    expect(() =>
      validateSessionSnapshot({ ...makeSampleSnapshot(), apiKey: 'secret' }),
    ).toThrow(/unexpected property/i);
    expect(() =>
      validateSessionSnapshot({
        ...makeSampleSnapshot(),
        systemInstruction: 'override',
      }),
    ).toThrow(/unexpected property/i);
    expect(() =>
      validateSessionSnapshot({ ...makeSampleSnapshot(), savedAt: 'invalid' }),
    ).toThrow(/savedAt/i);
    expect(() =>
      validateSessionSnapshot({ ...makeSampleSnapshot(), model: '   ' }),
    ).toThrow(/model/i);
    expect(() =>
      validateSessionSnapshot({ ...makeSampleSnapshot(), workspaceName: '' }),
    ).toThrow(/workspaceName/i);
  });

  it('rejects negative, fractional, NaN, Infinity, or unsafe integer usage fields', () => {
    const badUsages: unknown[] = [
      { promptTokens: -1, candidatesTokens: 0, totalTokens: 0 },
      { promptTokens: 1.5, candidatesTokens: 0, totalTokens: 2 },
      { promptTokens: Number.NaN, candidatesTokens: 0, totalTokens: 0 },
      {
        promptTokens: Number.POSITIVE_INFINITY,
        candidatesTokens: 0,
        totalTokens: 0,
      },
      {
        promptTokens: Number.MAX_SAFE_INTEGER + 1,
        candidatesTokens: 0,
        totalTokens: 0,
      },
      { promptTokens: 1, candidatesTokens: 1 },
      { promptTokens: 1, candidatesTokens: 1, totalTokens: 2, extra: 0 },
    ];
    for (const usage of badUsages) {
      expect(() =>
        validateSessionSnapshot({ ...makeSampleSnapshot(), usage }),
      ).toThrow();
    }
  });

  it('rejects __proto__, constructor, prototype keys and non-plain prototypes', () => {
    const withProtoTop = JSON.parse(
      JSON.stringify(makeSampleSnapshot()).replace(
        '{',
        '{"__proto__":{"polluted":true},',
      ),
    ) as unknown;
    expect(() => validateSessionSnapshot(withProtoTop)).toThrow(/forbidden/i);

    const snapshotWithArgs = makeSampleSnapshot({
      history: makeSampleHistory(true),
    });
    const pollutedArgs = JSON.parse(
      '{"__proto__":{"polluted":true}}',
    ) as Record<string, unknown>;
    (snapshotWithArgs.history[1]!.parts[1] as { args: Record<string, unknown> }).args =
      pollutedArgs;
    expect(() => validateSessionSnapshot(snapshotWithArgs)).toThrow(/forbidden/i);

    const withConstructor = makeSampleSnapshot({
      history: makeSampleHistory(true),
    });
    (withConstructor.history[1]!.parts[1] as { args: Record<string, unknown> }).args = {
      nested: { constructor: { prototype: {} } },
    };
    expect(() => validateSessionSnapshot(withConstructor)).toThrow(/forbidden/i);

    const withPrototypeKey = makeSampleSnapshot({
      history: makeSampleHistory(true),
    });
    (withPrototypeKey.history[1]!.parts[1] as { args: Record<string, unknown> }).args = {
      prototype: {},
    };
    expect(() => validateSessionSnapshot(withPrototypeKey)).toThrow(/forbidden/i);

    // Non-plain prototype (e.g., Date instance)
    const withDate = makeSampleSnapshot({
      history: makeSampleHistory(true),
    });
    (withDate.history[1]!.parts[1] as { args: Record<string, unknown> }).args = {
      when: new Date(),
    };
    expect(() => validateSessionSnapshot(withDate)).toThrow();
  });

  it('enforces MAX_HISTORY_MESSAGES, MAX_PARTS_PER_MESSAGE, and MAX_JSON_DEPTH boundaries', () => {
    // Exactly 200 messages passes
    const maxMessages: ConversationMessage[] = [];
    for (let i = 0; i < MAX_HISTORY_MESSAGES / 2; i++) {
      maxMessages.push(
        { role: 'user', parts: [{ type: 'text', text: `u${i}` }] },
        { role: 'model', parts: [{ type: 'text', text: `m${i}` }] },
      );
    }
    expect(
      validateSessionSnapshot(makeSampleSnapshot({ history: maxMessages }))
        .history,
    ).toHaveLength(MAX_HISTORY_MESSAGES);

    // 202 messages fails
    const tooManyMessages: ConversationMessage[] = [
      ...maxMessages,
      { role: 'user', parts: [{ type: 'text', text: 'extra' }] },
      { role: 'model', parts: [{ type: 'text', text: 'extra' }] },
    ];
    expect(() =>
      validateSessionSnapshot(makeSampleSnapshot({ history: tooManyMessages })),
    ).toThrow(/200/);

    // Exactly 64 parts passes
    const maxParts = Array.from({ length: MAX_PARTS_PER_MESSAGE }, (_, i) => ({
      type: 'text' as const,
      text: `p${i}`,
    }));
    expect(
      validateSessionSnapshot(
        makeSampleSnapshot({
          history: [
            { role: 'user', parts: maxParts },
            { role: 'model', parts: [{ type: 'text', text: 'ok' }] },
          ],
        }),
      ).history[0]?.parts,
    ).toHaveLength(MAX_PARTS_PER_MESSAGE);

    // 65 parts fails
    const tooManyParts = [...maxParts, { type: 'text' as const, text: 'p65' }];
    expect(() =>
      validateSessionSnapshot(
        makeSampleSnapshot({
          history: [
            { role: 'user', parts: tooManyParts },
            { role: 'model', parts: [{ type: 'text', text: 'ok' }] },
          ],
        }),
      ),
    ).toThrow(/64/);

    // Depth boundary: snapshot(1) -> history(2) -> msg(3) -> parts(4) -> part(5) -> args(6..32 => 27 levels)
    const allowedDepthSnapshot = makeSampleSnapshot({
      history: makeSampleHistory(true),
    });
    (
      allowedDepthSnapshot.history[1]!.parts[1] as {
        args: Record<string, unknown>;
      }
    ).args = buildNestedObject(MAX_JSON_DEPTH - 5);
    expect(() => validateSessionSnapshot(allowedDepthSnapshot)).not.toThrow();

    const excessiveDepthSnapshot = makeSampleSnapshot({
      history: makeSampleHistory(true),
    });
    (
      excessiveDepthSnapshot.history[1]!.parts[1] as {
        args: Record<string, unknown>;
      }
    ).args = buildNestedObject(MAX_JSON_DEPTH - 4);
    expect(() => validateSessionSnapshot(excessiveDepthSnapshot)).toThrow(
      /depth/i,
    );
  });
});

describe('saveSession and loadSession', () => {
  it('saves and loads a session, creates .takt/.gitignore on first save, and excludes secrets', () => {
    const workspace = createTempDir();
    const saved = saveSession({
      workspaceRoot: workspace,
      name: 'latest',
      model: 'gemini-2.5-flash',
      history: makeSampleHistory(true),
      usage: makeSampleUsage(),
      savedAt: '2026-12-30T12:34:56.000Z',
    });

    expect(saved.name).toBe('latest');
    expect(saved.path).toBe(
      path.resolve(workspace, '.takt', 'sessions', 'latest.json'),
    );
    expect(saved.bytes).toBeGreaterThan(0);
    expect(saved.exceedsWarnSize).toBe(false);
    expect(saved.hasToolParts).toBe(true);
    expect(saved.snapshot.workspaceName).toBe(path.basename(workspace));

    // .takt/.gitignore created with '*\n'
    const gitignorePath = path.join(workspace, '.takt', '.gitignore');
    expect(fs.readFileSync(gitignorePath, 'utf8')).toBe('*\n');

    // On-disk JSON contains only allowed top-level keys (never apiKey/systemInstruction/env)
    const rawOnDisk = JSON.parse(fs.readFileSync(saved.path, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(Object.keys(rawOnDisk).sort()).toEqual([
      'history',
      'model',
      'savedAt',
      'usage',
      'version',
      'workspaceName',
    ]);

    const loaded = loadSession(workspace, 'latest');
    expect(loaded.name).toBe('latest');
    expect(loaded.path).toBe(saved.path);
    expect(loaded.bytes).toBe(saved.bytes);
    expect(loaded.hasToolParts).toBe(true);
    expect(loaded.snapshot).toEqual(saved.snapshot);
  });

  it('preserves an existing regular .takt/.gitignore and refuses a symlinked .takt/.gitignore', () => {
    const workspace = createTempDir();
    const taktDir = path.join(workspace, '.takt');
    fs.mkdirSync(taktDir);
    const gitignorePath = path.join(taktDir, '.gitignore');
    fs.writeFileSync(gitignorePath, 'sessions/\n', 'utf8');

    saveSession({
      workspaceRoot: workspace,
      name: 'first',
      model: 'gemini-2.5-flash',
      history: makeSampleHistory(false),
      usage: makeSampleUsage(),
    });
    expect(fs.readFileSync(gitignorePath, 'utf8')).toBe('sessions/\n');

    // Simulate symlinked .takt/.gitignore
    const workspace2 = createTempDir();
    const taktDir2 = path.join(workspace2, '.takt');
    fs.mkdirSync(taktDir2);
    const gitignore2 = path.join(taktDir2, '.gitignore');
    const outsideFile = path.join(createTempDir(), 'outside.txt');
    fs.writeFileSync(outsideFile, 'do not touch', 'utf8');

    if (tryCreateFileSymlink(outsideFile, gitignore2)) {
      expect(() =>
        saveSession({
          workspaceRoot: workspace2,
          name: 'first',
          model: 'gemini-2.5-flash',
          history: makeSampleHistory(false),
          usage: makeSampleUsage(),
        }),
      ).toThrow(/symlink/i);
    } else {
      const realLstat = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(gitignore2)) {
          return {
            isSymbolicLink: () => true,
            isFile: () => false,
            isDirectory: () => false,
          } as fs.Stats;
        }
        return realLstat(p, opts);
      });
      expect(() =>
        saveSession({
          workspaceRoot: workspace2,
          name: 'first',
          model: 'gemini-2.5-flash',
          history: makeSampleHistory(false),
          usage: makeSampleUsage(),
        }),
      ).toThrow(/symlink/i);
    }
  });

  it('refuses overwrite without force, atomically overwrites with force, and cleans up temp file on EPERM/EBUSY', () => {
    const workspace = createTempDir();
    saveSession({
      workspaceRoot: workspace,
      name: 'work',
      model: 'gemini-2.5-flash',
      history: makeSampleHistory(false),
      usage: makeSampleUsage(),
      savedAt: '2026-12-30T10:00:00.000Z',
    });

    // Without force -> conflict error
    expect(() =>
      saveSession({
        workspaceRoot: workspace,
        name: 'work',
        model: 'gemini-2.5-pro',
        history: makeSampleHistory(true),
        usage: makeSampleUsage(),
      }),
    ).toThrow(/already exists/i);

    // Original content preserved
    expect(loadSession(workspace, 'work').snapshot.model).toBe(
      'gemini-2.5-flash',
    );

    // With force -> atomic overwrite succeeds and leaves no temp files
    const overwritten = saveSession({
      workspaceRoot: workspace,
      name: 'work',
      model: 'gemini-2.5-pro',
      history: makeSampleHistory(true),
      usage: makeSampleUsage(),
      force: true,
      savedAt: '2026-12-30T11:00:00.000Z',
    });
    expect(overwritten.snapshot.model).toBe('gemini-2.5-pro');
    expect(loadSession(workspace, 'work').snapshot.model).toBe('gemini-2.5-pro');

    const sessionsDir = path.join(workspace, '.takt', 'sessions');
    expect(fs.readdirSync(sessionsDir)).toEqual(['work.json']);

    // Simulate Windows EBUSY on renameSync -> clear error + temp file cleaned up
    const ebusyError = Object.assign(new Error('EBUSY: resource busy'), {
      code: 'EBUSY',
    });
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw ebusyError;
    });

    expect(() =>
      saveSession({
        workspaceRoot: workspace,
        name: 'work',
        model: 'gemini-2.5-flash',
        history: makeSampleHistory(false),
        usage: makeSampleUsage(),
        force: true,
      }),
    ).toThrow(/EBUSY/);

    // No temp files left behind and previous file still intact
    expect(fs.readdirSync(sessionsDir)).toEqual(['work.json']);
    expect(loadSession(workspace, 'work').snapshot.model).toBe('gemini-2.5-pro');
  });

  it('rejects empty history and > 256 KiB payloads before creating .takt/, and flags > 64 KiB warning', () => {
    const workspace = createTempDir();

    // Empty history rejected before touching disk
    expect(() =>
      saveSession({
        workspaceRoot: workspace,
        name: 'empty',
        model: 'gemini-2.5-flash',
        history: [],
        usage: makeSampleUsage(),
      }),
    ).toThrow(/empty/i);
    expect(fs.existsSync(path.join(workspace, '.takt'))).toBe(false);

    // > 256 KiB rejected before touching disk
    const hugeText = 'x'.repeat(MAX_SESSION_BYTES);
    expect(() =>
      saveSession({
        workspaceRoot: workspace,
        name: 'huge',
        model: 'gemini-2.5-flash',
        history: [
          { role: 'user', parts: [{ type: 'text', text: hugeText }] },
          { role: 'model', parts: [{ type: 'text', text: 'ok' }] },
        ],
        usage: makeSampleUsage(),
      }),
    ).toThrow(/\/compact/i);
    expect(fs.existsSync(path.join(workspace, '.takt'))).toBe(false);

    // > 64 KiB but <= 256 KiB succeeds with exceedsWarnSize = true
    const mediumText = 'y'.repeat(WARN_SESSION_BYTES + 1024);
    const saved = saveSession({
      workspaceRoot: workspace,
      name: 'medium',
      model: 'gemini-2.5-flash',
      history: [
        { role: 'user', parts: [{ type: 'text', text: mediumText }] },
        { role: 'model', parts: [{ type: 'text', text: 'ok' }] },
      ],
      usage: makeSampleUsage(),
    });
    expect(saved.exceedsWarnSize).toBe(true);
    expect(saved.bytes).toBeGreaterThan(WARN_SESSION_BYTES);
    expect(saved.bytes).toBeLessThanOrEqual(MAX_SESSION_BYTES);
  });

  it('rejects oversized, deeply nested, invalid JSON, and __proto__ files on loadSession', () => {
    const workspace = createTempDir();
    const sessionsDir = path.join(workspace, '.takt', 'sessions');
    fs.mkdirSync(sessionsDir, { recursive: true });

    // Missing session
    expect(() => loadSession(workspace, 'missing')).toThrow(/not found/i);

    // Invalid JSON
    fs.writeFileSync(path.join(sessionsDir, 'badjson.json'), '{oops', 'utf8');
    expect(() => loadSession(workspace, 'badjson')).toThrow(/invalid JSON/i);

    // Oversized file (> 256 KiB)
    fs.writeFileSync(
      path.join(sessionsDir, 'oversized.json'),
      Buffer.alloc(MAX_SESSION_BYTES + 1, 0x20),
    );
    expect(() => loadSession(workspace, 'oversized')).toThrow(/exceed/i);

    // Deeply nested JSON DoS (5000 brackets caught by pre-parse depth scanner)
    const deepJson = `${'['.repeat(5000)}1${']'.repeat(5000)}`;
    fs.writeFileSync(path.join(sessionsDir, 'deep.json'), deepJson, 'utf8');
    expect(() => loadSession(workspace, 'deep')).toThrow(/depth/i);

    // __proto__ injection in raw JSON file
    const protoPayload = JSON.stringify(makeSampleSnapshot()).replace(
      '{',
      '{"__proto__":{"polluted":true},',
    );
    fs.writeFileSync(path.join(sessionsDir, 'proto.json'), protoPayload, 'utf8');
    expect(() => loadSession(workspace, 'proto')).toThrow(/forbidden/i);

    // Non-regular file (directory named dirsession.json)
    fs.mkdirSync(path.join(sessionsDir, 'dirsession.json'));
    expect(() => loadSession(workspace, 'dirsession')).toThrow(/regular file/i);
  });

  it('rejects file symlinks on loadSession and force saveSession (real symlink or lstat/ELOOP)', () => {
    const workspace = createTempDir();
    const sessionsDir = path.join(workspace, '.takt', 'sessions');
    fs.mkdirSync(sessionsDir, { recursive: true });

    const externalDir = createTempDir('takt-ext-file-');
    const targetFile = path.join(externalDir, 'secret.json');
    fs.writeFileSync(targetFile, JSON.stringify(makeSampleSnapshot()), 'utf8');
    const linkPath = path.join(sessionsDir, 'linked.json');

    if (tryCreateFileSymlink(targetFile, linkPath)) {
      expect(() => loadSession(workspace, 'linked')).toThrow(/symlink/i);
      expect(() =>
        saveSession({
          workspaceRoot: workspace,
          name: 'linked',
          model: 'gemini-2.5-flash',
          history: makeSampleHistory(false),
          usage: makeSampleUsage(),
          force: true,
        }),
      ).toThrow(/symlink/i);
    } else {
      // Simulate lstatSync reporting a symlink + ELOOP from openSync on Windows without symlink privileges
      fs.writeFileSync(linkPath, JSON.stringify(makeSampleSnapshot()), 'utf8');
      const realLstat = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(linkPath)) {
          return {
            isSymbolicLink: () => true,
            isFile: () => false,
            isDirectory: () => false,
          } as fs.Stats;
        }
        return realLstat(p, opts);
      });
      expect(() => loadSession(workspace, 'linked')).toThrow(/symlink/i);
      expect(() =>
        saveSession({
          workspaceRoot: workspace,
          name: 'linked',
          model: 'gemini-2.5-flash',
          history: makeSampleHistory(false),
          usage: makeSampleUsage(),
          force: true,
        }),
      ).toThrow(/symlink/i);
      // Verify no temp files left behind
      expect(fs.readdirSync(sessionsDir)).toEqual(['linked.json']);
    }

    // Also explicitly verify ELOOP from openSync (TOCTOU race after lstat)
    vi.restoreAllMocks();
    const racePath = path.join(sessionsDir, 'race.json');
    fs.writeFileSync(racePath, JSON.stringify(makeSampleSnapshot()), 'utf8');
    const eloopError = Object.assign(new Error('ELOOP'), { code: 'ELOOP' });
    vi.spyOn(fs, 'openSync').mockImplementationOnce(() => {
      throw eloopError;
    });
    expect(() => loadSession(workspace, 'race')).toThrow(/symlink/i);
  });

  it('rejects file that grows past MAX_SESSION_BYTES between fstatSync and readSync', () => {
    const workspace = createTempDir();
    const saved = saveSession({
      workspaceRoot: workspace,
      name: 'growing',
      model: 'gemini-2.5-flash',
      history: makeSampleHistory(false),
      usage: makeSampleUsage(),
    });

    // Replace file with oversized content, but mock fstatSync to report small size (TOCTOU growth)
    fs.writeFileSync(saved.path, Buffer.alloc(MAX_SESSION_BYTES + 128, 0x20));
    const realFstat = fs.fstatSync;
    vi.spyOn(fs, 'fstatSync').mockImplementationOnce((fd) => {
      const actual = realFstat(fd);
      return Object.assign(Object.create(Object.getPrototypeOf(actual)), actual, {
        size: 100,
        isFile: () => true,
      }) as fs.Stats;
    });

    expect(() => loadSession(workspace, 'growing')).toThrow(/exceed/i);
  });
});

describe('listSessionNames', () => {
  it('returns empty array when .takt or .takt/sessions does not exist', () => {
    const workspace = createTempDir();
    expect(listSessionNames(workspace)).toEqual([]);

    fs.mkdirSync(path.join(workspace, '.takt'));
    expect(listSessionNames(workspace)).toEqual([]);
  });

  it('lists only regular .json files whose stems pass validateSessionName', () => {
    const workspace = createTempDir();
    const sessionsDir = path.join(workspace, '.takt', 'sessions');
    fs.mkdirSync(sessionsDir, { recursive: true });

    // Valid session files
    fs.writeFileSync(path.join(sessionsDir, 'zeta.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(sessionsDir, 'alpha.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(sessionsDir, 'v1.2_beta-1.json'), '{}', 'utf8');

    // Entries that MUST be excluded
    fs.writeFileSync(path.join(sessionsDir, '.hidden.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(sessionsDir, '.tmp-alpha.123'), '{}', 'utf8');
    fs.writeFileSync(path.join(sessionsDir, 'notes.txt'), 'text', 'utf8');
    fs.writeFileSync(path.join(sessionsDir, 'bad name.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(sessionsDir, '-dash.json'), '{}', 'utf8');
    fs.mkdirSync(path.join(sessionsDir, 'subdir.json'));

    // Directory symlink named linkdir.json -> excluded because Dirent.isFile() is false
    const externalDir = createTempDir('takt-list-ext-');
    tryCreateDirSymlink(externalDir, path.join(sessionsDir, 'linkdir.json'));

    expect(listSessionNames(workspace)).toEqual([
      'alpha',
      'v1.2_beta-1',
      'zeta',
    ]);

    // Explicitly verify Dirent.isFile() === false (e.g. file symlink) and reserved names are excluded
    const mockDirent = (name: string, isFile: boolean): fs.Dirent =>
      ({
        name,
        isFile: () => isFile,
        isSymbolicLink: () => !isFile,
        isDirectory: () => false,
      }) as unknown as fs.Dirent;

    vi.spyOn(fs, 'readdirSync').mockReturnValueOnce([
      mockDirent('good.json', true),
      mockDirent('symlinked.json', false),
      mockDirent('CON.json', true),
      mockDirent('nul.txt.json', true),
      mockDirent('valid-2.json', true),
    ] as unknown as ReturnType<typeof fs.readdirSync>);

    expect(listSessionNames(workspace)).toEqual(['good', 'valid-2']);
  });

  it('rejects symlinked .takt or .takt/sessions directory', () => {
    const workspace = createTempDir();
    const externalDir = createTempDir('takt-list-symlink-');
    const taktLink = path.join(workspace, '.takt');

    if (tryCreateDirSymlink(externalDir, taktLink)) {
      expect(() => listSessionNames(workspace)).toThrow(/symlink/i);
    } else {
      fs.mkdirSync(taktLink);
      const realLstat = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(taktLink)) {
          return {
            isSymbolicLink: () => true,
            isDirectory: () => false,
            isFile: () => false,
          } as fs.Stats;
        }
        return realLstat(p, opts);
      });
      expect(() => listSessionNames(workspace)).toThrow(/symlink/i);
    }
  });
});
