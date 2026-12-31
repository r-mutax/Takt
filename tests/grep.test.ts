import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGrepTool, grepTool } from '../src/tools/grep.js';
import type { ToolContext } from '../src/types.js';

describe('grepTool', () => {
  let tmpDir: string;
  let outsideDir: string;
  let ctx: ToolContext;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-grep-'));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-grep-out-'));
    ctx = { workspaceRoot: tmpDir };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    await fs.rm(outsideDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  it('declares read capability and requiresConfirmation: false', () => {
    expect(grepTool.definition.name).toBe('grep');
    expect(grepTool.capability).toBe('read');
    expect(grepTool.requiresConfirmation).toBe(false);
  });

  it('validates parameters strictly', async () => {
    const emptyPattern = await grepTool.execute({ pattern: '' }, ctx);
    expect(emptyPattern.ok).toBe(false);

    const nonStringPattern = await grepTool.execute({ pattern: 42 }, ctx);
    expect(nonStringPattern.ok).toBe(false);

    const nonStringPath = await grepTool.execute(
      { pattern: 'hello', path: 123 },
      ctx,
    );
    expect(nonStringPath.ok).toBe(false);

    const nonBoolRegex = await grepTool.execute(
      { pattern: 'hello', isRegex: 'true' },
      ctx,
    );
    expect(nonBoolRegex.ok).toBe(false);

    const nonBoolIgnoreCase = await grepTool.execute(
      { pattern: 'hello', ignoreCase: 1 },
      ctx,
    );
    expect(nonBoolIgnoreCase.ok).toBe(false);

    for (const badMax of [0, -5, 0.5, Number.NaN, Number.POSITIVE_INFINITY, '10', null]) {
      const res = await grepTool.execute(
        { pattern: 'hello', maxMatches: badMax },
        ctx,
      );
      expect(res.ok).toBe(false);
    }
  });

  it('searches literals case-sensitively and case-insensitively with deterministic sorting', async () => {
    await fs.mkdir(path.join(tmpDir, 'sub'), { recursive: true });
    await fs.writeFile(
      path.join(tmpDir, 'Z.txt'),
      'Alpha token\nSecond line',
      'utf8',
    );
    await fs.writeFile(
      path.join(tmpDir, 'a.txt'),
      'regex chars a.b[0]+ here\r\nTOKEN lower\rThird TOKEN line\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(tmpDir, 'sub', 'b.ts'),
      'const value = "Token";\n',
      'utf8',
    );

    const literal = await grepTool.execute({ pattern: 'a.b[0]+' }, ctx);
    expect(literal.ok).toBe(true);
    expect(literal.truncated).toBeUndefined();
    expect(literal.output).toBe('a.txt:1: regex chars a.b[0]+ here');

    const caseSensitive = await grepTool.execute({ pattern: 'TOKEN' }, ctx);
    expect(caseSensitive.ok).toBe(true);
    expect(caseSensitive.output).toBe(
      'a.txt:2: TOKEN lower\na.txt:3: Third TOKEN line',
    );

    const caseInsensitive = await grepTool.execute(
      { pattern: 'token', ignoreCase: true },
      ctx,
    );
    expect(caseInsensitive.ok).toBe(true);
    expect(caseInsensitive.output).toBe(
      [
        'Z.txt:1: Alpha token',
        'a.txt:2: TOKEN lower',
        'a.txt:3: Third TOKEN line',
        'sub/b.ts:1: const value = "Token";',
      ].join('\n'),
    );

    const none = await grepTool.execute({ pattern: 'NOT_PRESENT' }, ctx);
    expect(none.ok).toBe(true);
    expect(none.truncated).toBeUndefined();
    expect(none.output).toBe('(no matches found)');
  });

  it('supports regex matching and enforces regex safety bounds', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'code.ts'),
      'fn foo1()\nfn foo2()\nconst bar = 1;\n',
      'utf8',
    );

    const regexRes = await grepTool.execute(
      { pattern: 'fn\\s+foo\\d+', isRegex: true },
      ctx,
    );
    expect(regexRes.ok).toBe(true);
    expect(regexRes.output).toBe('code.ts:1: fn foo1()\ncode.ts:2: fn foo2()');

    const regexIgnoreCase = await grepTool.execute(
      { pattern: 'FN\\s+FOO2', isRegex: true, ignoreCase: true },
      ctx,
    );
    expect(regexIgnoreCase.ok).toBe(true);
    expect(regexIgnoreCase.output).toBe('code.ts:2: fn foo2()');

    const tooLong = await grepTool.execute(
      { pattern: 'a'.repeat(257), isRegex: true },
      ctx,
    );
    expect(tooLong.ok).toBe(false);

    const backref = await grepTool.execute(
      { pattern: '(foo)\\1', isRegex: true },
      ctx,
    );
    expect(backref.ok).toBe(false);

    const invalidRegex = await grepTool.execute(
      { pattern: '[unclosed', isRegex: true },
      ctx,
    );
    expect(invalidRegex.ok).toBe(false);
  });

  it('slices lines at 2000 chars before matching and caps snippets at 200 chars', async () => {
    const beyondBoundary = `${'x'.repeat(2000)}HIDDEN_AFTER_2000`;
    const longMatchLine = `NEEDLE_${'y'.repeat(250)}`;
    await fs.writeFile(
      path.join(tmpDir, 'long.txt'),
      `${beyondBoundary}\n${longMatchLine}\n`,
      'utf8',
    );

    const missed = await grepTool.execute({ pattern: 'HIDDEN_AFTER_2000' }, ctx);
    expect(missed.ok).toBe(true);
    expect(missed.output).toBe('(no matches found)');

    const hit = await grepTool.execute({ pattern: 'NEEDLE_' }, ctx);
    expect(hit.ok).toBe(true);
    const prefix = 'long.txt:2: ';
    expect(hit.output.startsWith(`${prefix}NEEDLE_`)).toBe(true);
    const snippet = hit.output.slice(prefix.length);
    expect(snippet.length).toBe(200);
    expect(snippet.endsWith('...')).toBe(true);
  });

  it('blocks direct .env, escape, missing, oversized, and binary targets', async () => {
    await fs.writeFile(path.join(tmpDir, '.env'), 'SECRET=needle', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.local'), 'SECRET=needle', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, '.env.example'),
      'EXAMPLE=needle',
      'utf8',
    );
    await fs.writeFile(path.join(outsideDir, 'outside.txt'), 'needle', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, 'big.txt'),
      Buffer.alloc(512 * 1024 + 1, 'a'),
    );
    await fs.writeFile(
      path.join(tmpDir, 'bin.dat'),
      Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01]),
    );
    await fs.writeFile(path.join(tmpDir, 'ok.txt'), 'needle here', 'utf8');

    expect((await grepTool.execute({ pattern: 'needle', path: '.env' }, ctx)).ok).toBe(false);
    expect((await grepTool.execute({ pattern: 'needle', path: '.env.local' }, ctx)).ok).toBe(false);
    expect((await grepTool.execute({ pattern: 'needle', path: '../outside.txt' }, ctx)).ok).toBe(false);
    expect((await grepTool.execute({ pattern: 'needle', path: 'missing.txt' }, ctx)).ok).toBe(false);
    expect((await grepTool.execute({ pattern: 'a', path: 'big.txt' }, ctx)).ok).toBe(false);
    expect((await grepTool.execute({ pattern: 'needle', path: 'bin.dat' }, ctx)).ok).toBe(false);

    const exampleRes = await grepTool.execute(
      { pattern: 'needle', path: '.env.example' },
      ctx,
    );
    expect(exampleRes.ok).toBe(true);
    expect(exampleRes.output).toBe('.env.example:1: EXAMPLE=needle');

    const directOk = await grepTool.execute(
      { pattern: 'needle', path: 'ok.txt' },
      ctx,
    );
    expect(directOk.ok).toBe(true);
    expect(directOk.output).toBe('ok.txt:1: needle here');
  });

  it('ignores .git/node_modules/dist and silently skips .env, oversized, binary, and symlinked dirs during traversal', async () => {
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'dist'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'real-dir'), { recursive: true });

    await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), 'needle', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, 'node_modules', 'pkg', 'index.js'),
      'needle',
      'utf8',
    );
    await fs.writeFile(path.join(tmpDir, 'dist', 'out.js'), 'needle', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'needle', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.production'), 'needle', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, 'oversized.txt'),
      `needle\n${'a'.repeat(512 * 1024)}`,
      'utf8',
    );
    await fs.writeFile(
      path.join(tmpDir, 'binary.bin'),
      Buffer.concat([Buffer.from('needle'), Buffer.from([0]), Buffer.from('end')]),
    );
    await fs.writeFile(path.join(tmpDir, 'real-dir', 'inside.txt'), 'needle', 'utf8');
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'needle', 'utf8');

    const res = await grepTool.execute({ pattern: 'needle' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.output).toBe('real-dir/inside.txt:1: needle');
  });

  it('never recurses into symlinked directories (even when Dirent reports isDirectory) and skips unreadable files during traversal', async () => {
    const subDir = path.join(tmpDir, 'real-sub');
    await fs.mkdir(subDir, { recursive: true });
    const originalRealpath = fs.realpath.bind(fs);

    const makeDirent = (
      name: string,
      kind: 'file' | 'dir' | 'symlink' | 'symlink-dir',
    ): Dirent =>
      ({
        name,
        parentPath: tmpDir,
        path: tmpDir,
        isFile: () => kind === 'file',
        isDirectory: () => kind === 'dir' || kind === 'symlink-dir',
        isSymbolicLink: () => kind === 'symlink' || kind === 'symlink-dir',
        isBlockDevice: () => false,
        isCharacterDevice: () => false,
        isFIFO: () => false,
        isSocket: () => false,
      }) as Dirent;

    vi.spyOn(fs, 'realpath').mockImplementation(async (target) => {
      const targetStr = String(target);
      if (targetStr.endsWith('symlink-dir')) {
        return originalRealpath(subDir);
      }
      if (targetStr.endsWith('dangling-link.txt')) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return originalRealpath(target);
    });

    const readdirSpy = vi
      .spyOn(fs, 'readdir')
      .mockImplementation((async (dirPath: unknown) => {
        if (String(dirPath) === path.resolve(tmpDir)) {
          return [
            makeDirent('dangling-link.txt', 'symlink'),
            makeDirent('good.txt', 'file'),
            makeDirent('symlink-dir', 'symlink-dir'),
            makeDirent('unreadable.txt', 'file'),
          ];
        }
        throw new Error(`Unexpected recursion into ${String(dirPath)}`);
      }) as typeof fs.readdir);

    vi.spyOn(fs, 'stat').mockImplementation((async (target: unknown) => {
      const targetStr = String(target);
      if (targetStr === path.resolve(tmpDir)) {
        return { isDirectory: () => true, isFile: () => false, size: 0 } as Stats;
      }
      if (targetStr.endsWith('symlink-dir')) {
        // Points to a directory, so stat reports isDirectory: true, isFile: false
        return { isDirectory: () => true, isFile: () => false, size: 0 } as Stats;
      }
      return { isDirectory: () => false, isFile: () => true, size: 16 } as Stats;
    }) as typeof fs.stat);

    vi.spyOn(fs, 'readFile').mockImplementation((async (target: unknown) => {
      if (String(target).endsWith('unreadable.txt')) {
        throw Object.assign(new Error('EACCES: permission denied'), {
          code: 'EACCES',
        });
      }
      return Buffer.from('needle in good file\n', 'utf8');
    }) as typeof fs.readFile);

    const res = await grepTool.execute({ pattern: 'needle' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.output).toBe('good.txt:1: needle in good file');
    expect(readdirSpy).toHaveBeenCalledTimes(1);
  });

  it('enforces maxMatches flooring, upper bound of 100, and truncated footer', async () => {
    const lines = Array.from({ length: 105 }, (_, i) => `hit line ${i + 1}`).join(
      '\n',
    );
    await fs.writeFile(path.join(tmpDir, 'many.txt'), lines, 'utf8');

    const floored = await grepTool.execute(
      { pattern: 'hit', maxMatches: 2.9 },
      ctx,
    );
    expect(floored.ok).toBe(true);
    expect(floored.truncated).toBe(true);
    expect(floored.output).toContain('many.txt:1: hit line 1');
    expect(floored.output).toContain('many.txt:2: hit line 2');
    expect(floored.output).not.toContain('many.txt:3:');
    expect(floored.output).toContain('maxMatches limit (2)');

    const clamped = await grepTool.execute(
      { pattern: 'hit', maxMatches: 500 },
      ctx,
    );
    expect(clamped.ok).toBe(true);
    expect(clamped.truncated).toBe(true);
    const resultLines = clamped.output.split('\n');
    // 100 match lines + 1 blank/footer line from `\n... [...]`
    expect(resultLines.filter((l) => l.startsWith('many.txt:'))).toHaveLength(100);
    expect(clamped.output).toContain('maxMatches limit (100)');
  });

  it('stops early at MAX_FILES_SCANNED (2000) with truncated: true and footer notice', async () => {
    const entries: Dirent[] = Array.from({ length: 2005 }, (_, idx) => {
      const name = `f-${String(idx).padStart(4, '0')}.txt`;
      return {
        name,
        parentPath: tmpDir,
        path: tmpDir,
        isFile: () => true,
        isDirectory: () => false,
        isSymbolicLink: () => false,
        isBlockDevice: () => false,
        isCharacterDevice: () => false,
        isFIFO: () => false,
        isSocket: () => false,
      } as Dirent;
    });

    vi.spyOn(fsSync, 'realpathSync').mockImplementation(((p: unknown) =>
      String(p)) as typeof fsSync.realpathSync);
    vi.spyOn(fs, 'readdir').mockResolvedValue(entries);
    vi.spyOn(fs, 'stat').mockImplementation((async (target: unknown) => {
      if (String(target) === path.resolve(tmpDir)) {
        return { isDirectory: () => true, isFile: () => false, size: 0 } as Stats;
      }
      return { isDirectory: () => false, isFile: () => true, size: 10 } as Stats;
    }) as typeof fs.stat);
    const readFileSpy = vi
      .spyOn(fs, 'readFile')
      .mockImplementation((async (target: unknown) => {
        if (String(target).endsWith('f-2004.txt')) {
          return Buffer.from('late needle', 'utf8');
        }
        return Buffer.from('plain text', 'utf8');
      }) as typeof fs.readFile);

    const fixedClockGrep = createGrepTool({ now: () => 0 });
    const res = await fixedClockGrep.execute({ pattern: 'late needle' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    expect(res.output).toContain('(no matches found)');
    expect(res.output).toContain('max files limit (2000)');
    expect(readFileSpy).toHaveBeenCalledTimes(2000);
  });

  it('stops early at MAX_SCAN_MS using injectable now clock', async () => {
    await fs.writeFile(path.join(tmpDir, 'a.txt'), 'match one', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'b.txt'), 'match two', 'utf8');

    let tick = 0;
    const timedGrep = createGrepTool({
      now: () => {
        tick += 1;
        // 1st call: startTime = 0; 2nd/3rd call: 100ms; subsequent calls: 6000ms
        return tick <= 3 ? 100 : 6000;
      },
    });

    const res = await timedGrep.execute({ pattern: 'match' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    expect(res.output).toContain('a.txt:1: match one');
    expect(res.output).not.toContain('b.txt:1:');
    expect(res.output).toContain('max scan time (5000ms)');
  });

  it('applies .gitignore and .taktignore rules, allows !dist overrides, and never exposes ignore truncation metadata', async () => {
    await fs.mkdir(path.join(tmpDir, 'dist'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'coverage'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'dist', 'out.js'), 'needle dist\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'coverage', 'lcov.info'), 'needle cov\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'debug.log'), 'needle log\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'SECRET=needle\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.sample'), 'SAMPLE=needle\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), 'needle git\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'keep.ts'), 'needle keep\n', 'utf8');

    // Over 500 rules triggers ignoreMatcher.truncated = true internally; must never leak to output
    const extraRules = Array.from({ length: 505 }, (_, i) => `unused-${i}.tmp`).join('\n');
    await fs.writeFile(
      path.join(tmpDir, '.gitignore'),
      `*.log\ncoverage/\nkeep.ts\n!.env\n!.git\n${extraRules}\n`,
      'utf8',
    );
    await fs.writeFile(
      path.join(tmpDir, '.taktignore'),
      '!dist\n!keep.ts\n',
      'utf8',
    );

    const res = await grepTool.execute({ pattern: 'needle' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.truncated).toBeUndefined();
    expect(res.output).toBe(
      [
        '.env.sample:1: SAMPLE=needle',
        'dist/out.js:1: needle dist',
        'keep.ts:1: needle keep',
      ].join('\n'),
    );
  });

  it('allows explicit non-security ignored paths (path: dist, dist/out.js) and keeps .env.sample accessible', async () => {
    await fs.mkdir(path.join(tmpDir, 'dist', 'nested'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'dist', 'out.js'), 'needle in dist\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'dist', 'nested', 'sub.js'), 'needle in nested\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.sample'), 'SAMPLE=needle\n', 'utf8');

    const distDirRes = await grepTool.execute({ pattern: 'needle', path: 'dist' }, ctx);
    expect(distDirRes.ok).toBe(true);
    expect(distDirRes.output).toBe(
      [
        'dist/nested/sub.js:1: needle in nested',
        'dist/out.js:1: needle in dist',
      ].join('\n'),
    );

    const distFileRes = await grepTool.execute({ pattern: 'needle', path: 'dist/out.js' }, ctx);
    expect(distFileRes.ok).toBe(true);
    expect(distFileRes.output).toBe('dist/out.js:1: needle in dist');

    const sampleRes = await grepTool.execute({ pattern: 'needle', path: '.env.sample' }, ctx);
    expect(sampleRes.ok).toBe(true);
    expect(sampleRes.output).toBe('.env.sample:1: SAMPLE=needle');
  });

  it('blocks symlinked .git and .env targets via Layer 0 realpath checks on explicit path and during traversal', async () => {
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), 'needle git\n', 'utf8');
    await fs.mkdir(path.join(tmpDir, '.env'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.env', 'creds.txt'), 'needle creds\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'git-link'), 'placeholder\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'secret.txt'), 'placeholder\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'safe.txt'), 'needle safe\n', 'utf8');

    const realTmp = await fs.realpath(tmpDir);
    const originalRealpath = fs.realpath.bind(fs);
    const originalRealpathSync = fsSync.realpathSync;

    vi.spyOn(fsSync, 'realpathSync').mockImplementation(((p: unknown) => {
      const target = String(p);
      if (target.endsWith('git-link')) {
        return path.join(realTmp, '.git');
      }
      if (target.endsWith('secret.txt')) {
        return path.join(realTmp, '.env', 'creds.txt');
      }
      return originalRealpathSync(target);
    }) as typeof fsSync.realpathSync);

    vi.spyOn(fs, 'realpath').mockImplementation(async (p) => {
      const target = String(p);
      if (target.endsWith('git-link')) {
        return path.join(realTmp, '.git');
      }
      if (target.endsWith('secret.txt')) {
        return path.join(realTmp, '.env', 'creds.txt');
      }
      return originalRealpath(p);
    });

    // Explicit path checks
    const gitLinkRes = await grepTool.execute({ pattern: 'needle', path: 'git-link' }, ctx);
    expect(gitLinkRes.ok).toBe(false);

    const secretLinkRes = await grepTool.execute({ pattern: 'needle', path: 'secret.txt' }, ctx);
    expect(secretLinkRes.ok).toBe(false);

    const directGitRes = await grepTool.execute({ pattern: 'needle', path: '.git' }, ctx);
    expect(directGitRes.ok).toBe(false);

    const directEnvNestedRes = await grepTool.execute(
      { pattern: 'needle', path: '.env/creds.txt' },
      ctx,
    );
    expect(directEnvNestedRes.ok).toBe(false);

    // Traversal skips symlinked entries resolving to .git / .env/creds.txt
    const makeDirent = (name: string, kind: 'file' | 'symlink'): Dirent =>
      ({
        name,
        parentPath: tmpDir,
        path: tmpDir,
        isFile: () => kind === 'file',
        isDirectory: () => false,
        isSymbolicLink: () => kind === 'symlink',
        isBlockDevice: () => false,
        isCharacterDevice: () => false,
        isFIFO: () => false,
        isSocket: () => false,
      }) as Dirent;

    vi.spyOn(fs, 'readdir').mockResolvedValue([
      makeDirent('git-link', 'symlink'),
      makeDirent('safe.txt', 'file'),
      makeDirent('secret.txt', 'symlink'),
    ]);

    const traversalRes = await grepTool.execute({ pattern: 'needle' }, ctx);
    expect(traversalRes.ok).toBe(true);
    expect(traversalRes.output).toBe('safe.txt:1: needle safe');
  });
});
