import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_BRACE_EXPANSIONS,
  MAX_PATTERN_LENGTH,
  compileGlob,
} from '../src/tools/glob-matcher.js';
import { createGlobTool, globTool } from '../src/tools/glob.js';
import type { ToolContext } from '../src/types.js';

function makeDirent(
  name: string,
  opts: {
    file?: boolean;
    dir?: boolean;
    symlink?: boolean;
    parentPath?: string;
  } = {},
): Dirent {
  const parentPath = opts.parentPath ?? '.';
  return {
    name,
    parentPath,
    path: parentPath,
    isFile: () => opts.file ?? false,
    isDirectory: () => opts.dir ?? false,
    isSymbolicLink: () => opts.symlink ?? false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
  } as Dirent;
}

describe('compileGlob', () => {
  it('matches *, ?, and standalone ** with POSIX semantics', () => {
    const singleStar = compileGlob('*.ts');
    expect(singleStar.ok).toBe(true);
    if (singleStar.ok) {
      expect(singleStar.value.matches('index.ts')).toBe(true);
      expect(singleStar.value.matches('src/index.ts')).toBe(false);
      expect(singleStar.value.matches('index.TS')).toBe(false);
    }

    const qMark = compileGlob('a?.ts');
    expect(qMark.ok).toBe(true);
    if (qMark.ok) {
      expect(qMark.value.matches('ab.ts')).toBe(true);
      expect(qMark.value.matches('a.ts')).toBe(false);
      expect(qMark.value.matches('abc.ts')).toBe(false);
      expect(qMark.value.matches('a/b.ts')).toBe(false);
    }

    const doubleStarPrefix = compileGlob('**/*.ts');
    expect(doubleStarPrefix.ok).toBe(true);
    if (doubleStarPrefix.ok) {
      expect(doubleStarPrefix.value.matches('index.ts')).toBe(true);
      expect(doubleStarPrefix.value.matches('src/a.ts')).toBe(true);
      expect(doubleStarPrefix.value.matches('src/a/b/c.ts')).toBe(true);
      expect(doubleStarPrefix.value.matches('src/a/b/c.js')).toBe(false);
    }

    const doubleStarMiddle = compileGlob('a/**/b.ts');
    expect(doubleStarMiddle.ok).toBe(true);
    if (doubleStarMiddle.ok) {
      expect(doubleStarMiddle.value.matches('a/b.ts')).toBe(true);
      expect(doubleStarMiddle.value.matches('a/x/b.ts')).toBe(true);
      expect(doubleStarMiddle.value.matches('a/x/y/b.ts')).toBe(true);
      expect(doubleStarMiddle.value.matches('other/b.ts')).toBe(false);
    }

    const doubleStarOnly = compileGlob('**');
    expect(doubleStarOnly.ok).toBe(true);
    if (doubleStarOnly.ok) {
      expect(doubleStarOnly.value.matches('a.ts')).toBe(true);
      expect(doubleStarOnly.value.matches('a/b/c.ts')).toBe(true);
      expect(doubleStarOnly.value.matches('')).toBe(false);
    }
  });

  it('handles pathological wildcard patterns in linear/polynomial time without ReDoS', () => {
    const compiled = compileGlob('a*a*a*a*a*a*a*a*a*a*b');
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      const start = performance.now();
      expect(compiled.value.matches(`${'a'.repeat(100)}c`)).toBe(false);
      expect(compiled.value.matches(`${'a'.repeat(100)}b`)).toBe(true);
      expect(performance.now() - start).toBeLessThan(100);
    }
  });

  it('expands flat {a,b} braces up to 16 combinations and rejects > 16 pre-flight', () => {
    const okBraces = compileGlob('{src,tests}/**/*.{ts,tsx}');
    expect(okBraces.ok).toBe(true);
    if (okBraces.ok) {
      expect(okBraces.value.patterns).toEqual([
        'src/**/*.ts',
        'src/**/*.tsx',
        'tests/**/*.ts',
        'tests/**/*.tsx',
      ]);
      expect(okBraces.value.matches('src/a/b.tsx')).toBe(true);
      expect(okBraces.value.matches('tests/a.ts')).toBe(true);
      expect(okBraces.value.matches('docs/a.ts')).toBe(false);
    }

    const exactLimit = compileGlob('{a,b}{c,d}{e,f}{g,h}.ts');
    expect(exactLimit.ok).toBe(true);
    if (exactLimit.ok) {
      expect(exactLimit.value.patterns).toHaveLength(MAX_BRACE_EXPANSIONS);
    }

    const overCartesian = compileGlob('{a,b}{c,d}{e,f}{g,h}{i,j}.ts');
    expect(overCartesian.ok).toBe(false);

    const seventeenItems = `{${Array.from({ length: 17 }, (_, i) => `f${i}`).join(',')}}.ts`;
    expect(compileGlob(seventeenItems).ok).toBe(false);
  });

  it('rejects malformed brace groups, empty/whitespace patterns, null bytes, and > 256 length', () => {
    const invalidPatterns = [
      '',
      '   ',
      '\t\n',
      'src/\0*.ts',
      'a'.repeat(MAX_PATTERN_LENGTH + 1),
      '{}',
      '{a}',
      '{,a}',
      '{a,}',
      '{a,,b}',
      '{a,{b,c}}',
      '{a,b',
      'a,b}',
    ];

    for (const pat of invalidPatterns) {
      expect(compileGlob(pat).ok).toBe(false);
    }

    expect(compileGlob('a'.repeat(MAX_PATTERN_LENGTH)).ok).toBe(true);
  });

  it('normalizes ./ and \\ while rejecting ., ./, ././a, .//a, leading/trailing /, //, drive prefixes, and ..', () => {
    const normalizedDotSlash = compileGlob('./src\\*.ts');
    expect(normalizedDotSlash.ok).toBe(true);
    if (normalizedDotSlash.ok) {
      expect(normalizedDotSlash.value.patterns).toEqual(['src/*.ts']);
      expect(normalizedDotSlash.value.matches('src/a.ts')).toBe(true);
    }

    const invalidPaths = [
      '.',
      './',
      '.\\',
      '././a',
      '.\\./a',
      './/a',
      '.\\\\a',
      '/abs/*.ts',
      'src/',
      'src//*.ts',
      'C:/src/*.ts',
      'c:\\src\\*.ts',
      'src/./a.ts',
      'src/../a.ts',
      '../outside.ts',
      'src/{a,../b}.ts',
      '{./,a}',
      '{././,a/}b.ts',
    ];

    for (const pat of invalidPaths) {
      expect(compileGlob(pat).ok).toBe(false);
    }
  });
});

describe('globTool', () => {
  let tmpDir: string;
  let outsideDir: string;
  let ctx: ToolContext;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-glob-'));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-glob-out-'));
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
    expect(globTool.definition.name).toBe('glob');
    expect(globTool.capability).toBe('read');
    expect(globTool.requiresConfirmation).toBe(false);
  });

  it('validates parameters strictly', async () => {
    expect((await globTool.execute({}, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: 123 }, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: '  ' }, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: '*.ts', path: 42 }, ctx)).ok).toBe(false);

    for (const badMax of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, '10', null]) {
      const res = await globTool.execute(
        { pattern: '*.ts', maxResults: badMax },
        ctx,
      );
      expect(res.ok).toBe(false);
    }
  });

  it('matches files relative to path, returns workspace-relative POSIX paths sorted by codepoint, and handles 0 matches', async () => {
    await fs.mkdir(path.join(tmpDir, 'src', 'nested'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, '.agents', 'skills'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'Z.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'B.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'a.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'nested', 'c.tsx'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.agents', 'skills', 's.md'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.example'), '', 'utf8');

    const rootAllTs = await globTool.execute({ pattern: '**/*.{ts,tsx}' }, ctx);
    expect(rootAllTs.ok).toBe(true);
    expect(rootAllTs.truncated).toBeUndefined();
    expect(rootAllTs.output).toBe(
      ['Z.ts', 'src/B.ts', 'src/a.ts', 'src/nested/c.tsx'].join('\n'),
    );

    const scoped = await globTool.execute(
      { pattern: '*.ts', path: 'src' },
      ctx,
    );
    expect(scoped.ok).toBe(true);
    expect(scoped.output).toBe(['src/B.ts', 'src/a.ts'].join('\n'));

    const emptyPathScoped = await globTool.execute(
      { pattern: '.agents/**/*.md', path: '' },
      ctx,
    );
    expect(emptyPathScoped.ok).toBe(true);
    expect(emptyPathScoped.output).toBe('.agents/skills/s.md');

    const envExample = await globTool.execute({ pattern: '.env.*' }, ctx);
    expect(envExample.ok).toBe(true);
    expect(envExample.output).toBe('.env.example');

    const none = await globTool.execute({ pattern: '**/*.rs' }, ctx);
    expect(none.ok).toBe(true);
    expect(none.truncated).toBeUndefined();
    expect(none.output).toBe('(no matching files found)');
  });

  it('ignores .git, node_modules, dist and excludes protected .env files', async () => {
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'dist'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.git', 'config.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'node_modules', 'pkg', 'a.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'dist', 'out.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'SECRET=1', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.local'), 'SECRET=2', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'keep.ts'), '', 'utf8');

    const res = await globTool.execute({ pattern: '**' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.output).toBe('keep.ts');
  });

  it('rejects invalid, missing, file, .env, escaping, or unreadable startDir', async () => {
    await fs.writeFile(path.join(tmpDir, 'file.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'SECRET=1', 'utf8');

    expect((await globTool.execute({ pattern: '*', path: '../outside' }, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: '*', path: '.env' }, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: '*', path: 'missing-dir' }, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: '*', path: 'file.ts' }, ctx)).ok).toBe(false);

    vi.spyOn(fs, 'readdir').mockRejectedValueOnce(
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    );
    const unreadableStart = await globTool.execute({ pattern: '*' }, ctx);
    expect(unreadableStart.ok).toBe(false);
  });

  it('checks symlink before directory, blocks dir/junction recursion, escaping symlinks, and .env symlinks', async () => {
    const subDir = path.join(tmpDir, 'sub');
    const unreadableChild = path.join(tmpDir, 'locked');

    const readdirSpy = vi
      .spyOn(fs, 'readdir')
      .mockImplementation((async (dirPath: unknown) => {
        const dirStr = String(dirPath);
        if (dirStr === path.resolve(tmpDir)) {
          return [
            makeDirent('dangling-link.ts', { symlink: true }),
            makeDirent('env-link.ts', { symlink: true }),
            makeDirent('escape-link.ts', { symlink: true }),
            makeDirent('good-link.ts', { symlink: true }),
            makeDirent('junction-or-dir-link', { dir: true, symlink: true }),
            makeDirent('locked', { dir: true }),
            makeDirent('regular.ts', { file: true }),
            makeDirent('socket.ts', {}),
            makeDirent('sub', { dir: true }),
          ];
        }
        if (dirStr === subDir) {
          return [makeDirent('inside.ts', { file: true })];
        }
        if (dirStr === unreadableChild) {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        throw new Error(`Unexpected recursion into ${dirStr}`);
      }) as typeof fs.readdir);

    const realTmp = await fs.realpath(tmpDir);
    const originalRealpath = fs.realpath.bind(fs);

    vi.spyOn(fsSync, 'existsSync').mockReturnValue(true);
    vi.spyOn(fsSync, 'realpathSync').mockImplementation(((p: unknown) => {
      const target = String(p);
      if (target.endsWith('escape-link.ts')) {
        return path.join(outsideDir, 'secret.ts');
      }
      if (target.endsWith('env-link.ts')) {
        return path.join(realTmp, '.env');
      }
      if (target.endsWith('good-link.ts')) {
        return path.join(realTmp, 'regular.ts');
      }
      return target;
    }) as typeof fsSync.realpathSync);

    vi.spyOn(fs, 'realpath').mockImplementation(async (p) => {
      const target = String(p);
      if (target.endsWith('dangling-link.ts')) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      if (target.endsWith('escape-link.ts')) {
        return path.join(outsideDir, 'secret.ts');
      }
      if (target.endsWith('env-link.ts')) {
        return path.join(realTmp, '.env');
      }
      if (target.endsWith('good-link.ts')) {
        return path.join(realTmp, 'regular.ts');
      }
      if (target.endsWith('junction-or-dir-link')) {
        return subDir;
      }
      return originalRealpath(p);
    });

    vi.spyOn(fs, 'stat').mockImplementation((async (target: unknown) => {
      const targetStr = String(target);
      if (targetStr === path.resolve(tmpDir) || targetStr.endsWith('junction-or-dir-link')) {
        return { isDirectory: () => true, isFile: () => false } as Stats;
      }
      if (targetStr.endsWith('dangling-link.ts')) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      if (targetStr.endsWith('socket.ts')) {
        return { isDirectory: () => false, isFile: () => false } as Stats;
      }
      return { isDirectory: () => false, isFile: () => true } as Stats;
    }) as typeof fs.stat);

    const res = await globTool.execute({ pattern: '**/*.ts' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.output).toBe(
      ['good-link.ts', 'regular.ts', 'sub/inside.ts'].join('\n'),
    );
    expect(readdirSpy).not.toHaveBeenCalledWith(
      path.join(tmpDir, 'junction-or-dir-link'),
      expect.anything(),
    );
  });

  it('enforces maxResults flooring, upper clamp of 200, and truncated footer', async () => {
    for (let i = 0; i < 205; i += 1) {
      await fs.writeFile(
        path.join(tmpDir, `f-${String(i).padStart(3, '0')}.ts`),
        '',
        'utf8',
      );
    }

    const floored = await globTool.execute(
      { pattern: '*.ts', maxResults: 2.9 },
      ctx,
    );
    expect(floored.ok).toBe(true);
    expect(floored.truncated).toBe(true);
    expect(floored.output).toContain('f-000.ts\nf-001.ts');
    expect(floored.output).not.toContain('f-002.ts');
    expect(floored.output).toContain('maxResults limit (2)');

    const clamped = await globTool.execute(
      { pattern: '*.ts', maxResults: 500 },
      ctx,
    );
    expect(clamped.ok).toBe(true);
    expect(clamped.truncated).toBe(true);
    const matchedLines = clamped.output
      .split('\n')
      .filter((line) => line.endsWith('.ts'));
    expect(matchedLines).toHaveLength(200);
    expect(clamped.output).toContain('maxResults limit (200)');
  });

  it('stops early at MAX_ENTRIES_SCANNED (5000) with truncated footer', async () => {
    const entries: Dirent[] = Array.from({ length: 5005 }, (_, idx) =>
      makeDirent(`f-${String(idx).padStart(4, '0')}.ts`, { file: true }),
    );

    vi.spyOn(fsSync, 'realpathSync').mockImplementation(((p: unknown) =>
      String(p)) as typeof fsSync.realpathSync);
    vi.spyOn(fs, 'readdir').mockResolvedValue(entries);
    vi.spyOn(fs, 'stat').mockImplementation((async (target: unknown) => {
      if (String(target) === path.resolve(tmpDir)) {
        return { isDirectory: () => true, isFile: () => false } as Stats;
      }
      return { isDirectory: () => false, isFile: () => true } as Stats;
    }) as typeof fs.stat);

    const fixedClockGlob = createGlobTool({ now: () => 0 });
    const res = await fixedClockGlob.execute({ pattern: 'f-5004.ts' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    expect(res.output).toContain('(no matching files found)');
    expect(res.output).toContain('max entries limit (5000)');
  });

  it('stops early at MAX_SCAN_MS (5000) using injectable now clock', async () => {
    await fs.writeFile(path.join(tmpDir, 'a.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'b.ts'), '', 'utf8');

    let tick = 0;
    const timedGlob = createGlobTool({
      now: () => {
        tick += 1;
        return tick <= 2 ? 100 : 6000;
      },
    });

    const res = await timedGlob.execute({ pattern: '*.ts' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    expect(res.output).toContain('a.ts');
    expect(res.output).not.toContain('b.ts');
    expect(res.output).toContain('max scan time (5000ms)');
  });

  it('applies .gitignore and .taktignore rules, allows !dist overrides, and never exposes ignore truncation metadata', async () => {
    await fs.mkdir(path.join(tmpDir, 'dist'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'coverage'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'dist', 'out.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'coverage', 'cov.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'ignored.log'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'SECRET=1', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.sample'), 'SAMPLE=1', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.git', 'hook.ts'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'keep.ts'), '', 'utf8');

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

    const res = await globTool.execute({ pattern: '**' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.truncated).toBeUndefined();
    expect(res.output).toBe(
      ['.env.sample', '.gitignore', '.taktignore', 'dist/out.ts', 'keep.ts'].join('\n'),
    );
  });

  it('allows explicit path: dist while blocking explicit .git, git-link -> .git, and secret.txt -> .env/creds.txt', async () => {
    await fs.mkdir(path.join(tmpDir, 'dist', 'sub'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'dist', 'out.js'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'dist', 'sub', 'helper.js'), '', 'utf8');
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), '', 'utf8');
    await fs.mkdir(path.join(tmpDir, '.env'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.env', 'creds.txt'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'keep.txt'), '', 'utf8');

    const distRes = await globTool.execute({ pattern: '**/*.js', path: 'dist' }, ctx);
    expect(distRes.ok).toBe(true);
    expect(distRes.output).toBe(['dist/out.js', 'dist/sub/helper.js'].join('\n'));

    expect((await globTool.execute({ pattern: '**', path: '.git' }, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: '**', path: '.env' }, ctx)).ok).toBe(false);

    const realTmp = await fs.realpath(tmpDir);
    const originalRealpath = fs.realpath.bind(fs);
    const originalRealpathSync = fsSync.realpathSync;

    vi.spyOn(fsSync, 'existsSync').mockReturnValue(true);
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

    expect((await globTool.execute({ pattern: '**', path: 'git-link' }, ctx)).ok).toBe(false);
    expect((await globTool.execute({ pattern: '**', path: 'secret.txt' }, ctx)).ok).toBe(false);

    // Traversal safely skips git-link -> .git, secret.txt -> .env/creds.txt, and broken-link -> ENOENT
    vi.spyOn(fs, 'readdir').mockResolvedValue([
      makeDirent('broken-link.txt', { symlink: true }),
      makeDirent('git-link', { symlink: true }),
      makeDirent('keep.txt', { file: true }),
      makeDirent('secret.txt', { symlink: true }),
    ]);

    const traversalRes = await globTool.execute({ pattern: '**' }, ctx);
    expect(traversalRes.ok).toBe(true);
    expect(traversalRes.output).toBe('keep.txt');
  });
});
