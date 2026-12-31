import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_IGNORE_FILE_BYTES,
  MAX_IGNORE_RULES,
  MAX_PATTERN_LENGTH,
  createWorkspaceIgnoreMatcher,
  inspectWorkspaceTarget,
  isSecurityBlocked,
  loadWorkspaceIgnore,
} from '../src/tools/workspace-ignore.js';
import { isProtectedEnvBasename } from '../src/tools/workspace-path.js';

async function tryCreateSymlink(
  target: string,
  linkPath: string,
  type: 'file' | 'dir' | 'junction',
): Promise<boolean> {
  try {
    await fs.symlink(target, linkPath, type);
    return true;
  } catch (error: unknown) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'EPERM' || code === 'EACCES') {
      return false;
    }
    throw error;
  }
}

describe('isProtectedEnvBasename', () => {
  it('blocks .env and .env.* variants case-insensitively', () => {
    expect(isProtectedEnvBasename('.env')).toBe(true);
    expect(isProtectedEnvBasename('.ENV')).toBe(true);
    expect(isProtectedEnvBasename('.env.local')).toBe(true);
    expect(isProtectedEnvBasename('.env.production')).toBe(true);
    expect(isProtectedEnvBasename('.Env.Secret')).toBe(true);
  });

  it('allows .env.example, .env.sample, and non-.env names', () => {
    expect(isProtectedEnvBasename('.env.example')).toBe(false);
    expect(isProtectedEnvBasename('.env.sample')).toBe(false);
    expect(isProtectedEnvBasename('.ENV.EXAMPLE')).toBe(false);
    expect(isProtectedEnvBasename('.Env.Sample')).toBe(false);
    expect(isProtectedEnvBasename('.envrc')).toBe(false);
    expect(isProtectedEnvBasename('my.env')).toBe(false);
  });
});

describe('createWorkspaceIgnoreMatcher — 4-layer evaluation & syntax', () => {
  it('enforces Layer 0 immutable floor (.git and protected .env) across all segments', () => {
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: '!.env\n!.env.local\n!.git\n!.git/**\n',
        taktignore: '!.env\n!.env*\n!.git\n!.git/\n',
      },
      { caseInsensitive: false },
    );

    expect(isSecurityBlocked('.git')).toBe(true);
    expect(isSecurityBlocked('.GIT/HEAD')).toBe(true);
    expect(isSecurityBlocked('packages/a/.git/config')).toBe(true);
    expect(isSecurityBlocked('.env')).toBe(true);
    expect(isSecurityBlocked('.ENV')).toBe(true);
    expect(isSecurityBlocked('.env.local')).toBe(true);
    expect(isSecurityBlocked('sub/.env/creds.txt')).toBe(true);
    expect(isSecurityBlocked('.env/.env.example')).toBe(true);
    expect(isSecurityBlocked('bad\0path')).toBe(true);

    expect(isSecurityBlocked('.env.example')).toBe(false);
    expect(isSecurityBlocked('.env.sample')).toBe(false);
    expect(isSecurityBlocked('sub/.env.example')).toBe(false);
    expect(isSecurityBlocked('')).toBe(false);
    expect(isSecurityBlocked('.')).toBe(false);

    // Negation rules in Layers 2 & 3 cannot unblock Layer 0
    expect(matcher.isEntryIgnored('.env', false)).toBe(true);
    expect(matcher.isEntryIgnored('.env.local', false)).toBe(true);
    expect(matcher.isEntryIgnored('.git', true)).toBe(true);
    expect(matcher.isEntryIgnored('.git/config', false)).toBe(true);
    expect(matcher.isIgnored('sub/.env/creds.txt', false)).toBe(true);
    expect(matcher.isIgnored('.env/.env.example', false)).toBe(true);

    // Allowed env templates remain unignored
    expect(matcher.isIgnored('.env.example', false)).toBe(false);
    expect(matcher.isIgnored('.env.sample', false)).toBe(false);
  });

  it('applies Layer 1 baseline (node_modules, dist with dirOnly: false) and supports !dist vs !dist/', () => {
    const defaultMatcher = createWorkspaceIgnoreMatcher(
      {},
      { caseInsensitive: false },
    );
    expect(defaultMatcher.isEntryIgnored('node_modules', true)).toBe(true);
    expect(defaultMatcher.isEntryIgnored('node_modules', false)).toBe(true);
    expect(defaultMatcher.isEntryIgnored('dist', true)).toBe(true);
    expect(defaultMatcher.isEntryIgnored('dist', false)).toBe(true);
    expect(defaultMatcher.isIgnored('dist/index.js', false)).toBe(true);
    expect(defaultMatcher.isEntryIgnored('dist/index.js', false)).toBe(false);
    expect(defaultMatcher.isEntryIgnored('packages/a/node_modules', true)).toBe(
      true,
    );

    const negateBoth = createWorkspaceIgnoreMatcher(
      { taktignore: '!dist\n!node_modules\n' },
      { caseInsensitive: false },
    );
    expect(negateBoth.isEntryIgnored('dist', true)).toBe(false);
    expect(negateBoth.isEntryIgnored('dist', false)).toBe(false);
    expect(negateBoth.isIgnored('dist/index.js', false)).toBe(false);
    expect(negateBoth.isEntryIgnored('node_modules', true)).toBe(false);

    const negateDirOnly = createWorkspaceIgnoreMatcher(
      { taktignore: '!dist/\n' },
      { caseInsensitive: false },
    );
    expect(negateDirOnly.isEntryIgnored('dist', true)).toBe(false);
    expect(negateDirOnly.isEntryIgnored('dist', false)).toBe(true);
    expect(negateDirOnly.isIgnored('dist/index.js', false)).toBe(false);
  });

  it('applies last-matching-rule wins across Layer 2 (.gitignore) and Layer 3 (.taktignore)', () => {
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: '*.log\n!keep.log\nbuild/\n',
        taktignore: 'keep.log\n!build/\n*.tmp\n',
      },
      { caseInsensitive: false },
    );

    expect(matcher.isIgnored('app.log', false)).toBe(true);
    expect(matcher.isIgnored('keep.log', false)).toBe(true);
    expect(matcher.isIgnored('build', true)).toBe(false);
    expect(matcher.isIgnored('build/out.js', false)).toBe(false);
    expect(matcher.isIgnored('cache/a.tmp', false)).toBe(true);
  });

  it('supports comments, trailing spaces/tabs, dirOnly /, anchoring, wildcards, and BOM/CRLF', () => {
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: [
          '\uFEFF# comment line',
          '   \t  ',
          '*.log   \t',
          'logs/',
          '/root.txt',
          'src/generated',
          '**/foo',
          'a/**/b',
          'file?.txt',
        ].join('\r\n'),
      },
      { caseInsensitive: false },
    );

    expect(matcher.isEntryIgnored('# comment line', false)).toBe(false);
    expect(matcher.isEntryIgnored('debug.log', false)).toBe(true);
    expect(matcher.isEntryIgnored('sub/debug.log', false)).toBe(true);

    expect(matcher.isEntryIgnored('logs', true)).toBe(true);
    expect(matcher.isEntryIgnored('logs', false)).toBe(false);

    expect(matcher.isEntryIgnored('root.txt', false)).toBe(true);
    expect(matcher.isEntryIgnored('sub/root.txt', false)).toBe(false);

    expect(matcher.isEntryIgnored('src/generated', true)).toBe(true);
    expect(matcher.isEntryIgnored('nested/src/generated', true)).toBe(false);

    expect(matcher.isEntryIgnored('foo', false)).toBe(true);
    expect(matcher.isEntryIgnored('x/y/foo', false)).toBe(true);

    expect(matcher.isEntryIgnored('a/b', false)).toBe(true);
    expect(matcher.isEntryIgnored('a/x/b', false)).toBe(true);
    expect(matcher.isEntryIgnored('a/x/y/b', false)).toBe(true);

    expect(matcher.isEntryIgnored('file1.txt', false)).toBe(true);
    expect(matcher.isEntryIgnored('file12.txt', false)).toBe(false);
  });

  it('matches trailing /** against descendants only, NOT the parent directory', () => {
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: 'dist/**\na/b/**\n**/cache/**\n',
        taktignore: '!dist\n',
      },
      { caseInsensitive: false },
    );

    // dist itself was unignored by !dist and is NOT matched by dist/**
    expect(matcher.isEntryIgnored('dist', true)).toBe(false);
    expect(matcher.isEntryIgnored('dist/out.js', false)).toBe(true);
    expect(matcher.isEntryIgnored('dist/sub/out.js', false)).toBe(true);

    expect(matcher.isEntryIgnored('a/b', true)).toBe(false);
    expect(matcher.isEntryIgnored('a/b/c.txt', false)).toBe(true);
    expect(matcher.isEntryIgnored('a/b/c/d.txt', false)).toBe(true);

    expect(matcher.isEntryIgnored('cache', true)).toBe(false);
    expect(matcher.isEntryIgnored('pkg/cache', true)).toBe(false);
    expect(matcher.isEntryIgnored('cache/item', false)).toBe(true);
    expect(matcher.isEntryIgnored('pkg/cache/sub/item', false)).toBe(true);

    // Trailing /**/ (dirOnly: true) matches descendant dirs only, not parent or descendant files
    const dirOnlyDescendant = createWorkspaceIgnoreMatcher(
      { gitignore: 'out/**/\n' },
      { caseInsensitive: false },
    );
    expect(dirOnlyDescendant.isEntryIgnored('out', true)).toBe(false);
    expect(dirOnlyDescendant.isEntryIgnored('out/file.js', false)).toBe(false);
    expect(dirOnlyDescendant.isEntryIgnored('out/sub', true)).toBe(true);
    expect(dirOnlyDescendant.isEntryIgnored('out/sub/deep', true)).toBe(true);
  });

  it('short-circuits ignored ancestors in isIgnored even when a child is negated', () => {
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: 'build/\n!build/keep.txt\n',
      },
      { caseInsensitive: false },
    );

    expect(matcher.isIgnored('build', true)).toBe(true);
    expect(matcher.isIgnored('build/keep.txt', false)).toBe(true);
    // Direct entry check does not consider parent so explicit path: 'build' can inspect children
    expect(matcher.isEntryIgnored('build/keep.txt', false)).toBe(false);
  });

  it('treats backslashes literally even when caseInsensitive is true (Windows semantics)', () => {
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: 'foo\\bar\nTempDir/\n',
      },
      { caseInsensitive: true },
    );

    // Backslash is NOT converted to a path separator
    expect(matcher.isEntryIgnored('foo/bar', false)).toBe(false);
    expect(matcher.isEntryIgnored('foo\\bar', false)).toBe(true);

    // Case-insensitive matching works on Layers 1-3
    expect(matcher.isEntryIgnored('tempdir', true)).toBe(true);
    expect(matcher.isEntryIgnored('DIST', true)).toBe(true);
    expect(matcher.isEntryIgnored('NODE_MODULES', true)).toBe(true);
  });

  it('enforces MAX_IGNORE_RULES (500) prioritizing .taktignore over .gitignore and skips invalid/oversized patterns', () => {
    const taktRules = Array.from({ length: 300 }, (_, i) => `takt-${i}.txt`);
    const gitRules = Array.from({ length: 300 }, (_, i) => `git-${i}.txt`);
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: gitRules.join('\n'),
        taktignore: taktRules.join('\n'),
      },
      { caseInsensitive: false },
    );

    expect(matcher.truncated).toBe(true);
    // All 300 .taktignore rules fit in the 500 budget
    expect(matcher.isEntryIgnored('takt-0.txt', false)).toBe(true);
    expect(matcher.isEntryIgnored('takt-299.txt', false)).toBe(true);
    // Only the first 200 .gitignore rules fit in the remaining budget
    expect(matcher.isEntryIgnored('git-0.txt', false)).toBe(true);
    expect(matcher.isEntryIgnored('git-199.txt', false)).toBe(true);
    expect(matcher.isEntryIgnored('git-200.txt', false)).toBe(false);

    // Exact 500 valid rules + comments/blank lines is NOT truncated
    const exactRules = Array.from(
      { length: MAX_IGNORE_RULES },
      (_, i) => `rule-${i}.txt`,
    );
    const exactMatcher = createWorkspaceIgnoreMatcher(
      {
        taktignore: `# header\n\n${exactRules.join('\n')}\n`,
        gitignore: '# comments only\n\n',
      },
      { caseInsensitive: false },
    );
    expect(exactMatcher.truncated).toBe(false);

    // 256-char pattern accepted, 257-char pattern skipped, null-byte pattern skipped
    const exactLen = 'a'.repeat(MAX_PATTERN_LENGTH);
    const tooLong = 'b'.repeat(MAX_PATTERN_LENGTH + 1);
    const lengthMatcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: `${exactLen}\n${tooLong}\nbad\0line\n`,
      },
      { caseInsensitive: false },
    );
    expect(lengthMatcher.truncated).toBe(false);
    expect(lengthMatcher.isEntryIgnored(exactLen, false)).toBe(true);
    expect(lengthMatcher.isEntryIgnored(tooLong, false)).toBe(false);
  });

  it('evaluates pathological wildcard patterns in linear/polynomial time without ReDoS', () => {
    const evilSegment = `${'a*'.repeat(30)}b`;
    const evilDoubleStar = `${'**/'.repeat(40)}target`;
    const matcher = createWorkspaceIgnoreMatcher(
      {
        gitignore: `${evilSegment}\n${evilDoubleStar}\n`,
      },
      { caseInsensitive: false },
    );

    const start = Date.now();
    expect(matcher.isEntryIgnored(`${'a'.repeat(200)}c`, false)).toBe(false);
    expect(
      matcher.isEntryIgnored(`${'x/'.repeat(50)}miss`, false),
    ).toBe(false);
    expect(
      matcher.isEntryIgnored(`${'x/'.repeat(50)}target`, false),
    ).toBe(true);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('loadWorkspaceIgnore & inspectWorkspaceTarget — filesystem & symlink security', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-ignore-test-'));
    workspaceDir = path.join(tmpRoot, 'workspace');
    outsideDir = path.join(tmpRoot, 'outside');
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('loads root .gitignore and .taktignore cleanly when present or absent', async () => {
    const emptyMatcher = await loadWorkspaceIgnore(workspaceDir, {
      caseInsensitive: false,
    });
    expect(emptyMatcher.truncated).toBe(false);
    expect(emptyMatcher.isEntryIgnored('dist', true)).toBe(true);
    expect(emptyMatcher.isEntryIgnored('src/app.ts', false)).toBe(false);

    await fs.writeFile(
      path.join(workspaceDir, '.gitignore'),
      '*.log\ncoverage/\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(workspaceDir, '.taktignore'),
      '!dist\nsecret-notes.md\n',
      'utf8',
    );

    const matcher = await loadWorkspaceIgnore(workspaceDir, {
      caseInsensitive: false,
    });
    expect(matcher.truncated).toBe(false);
    expect(matcher.isEntryIgnored('debug.log', false)).toBe(true);
    expect(matcher.isEntryIgnored('coverage', true)).toBe(true);
    expect(matcher.isEntryIgnored('dist', true)).toBe(false);
    expect(matcher.isEntryIgnored('secret-notes.md', false)).toBe(true);
  });

  it('handles 64 KiB truncation at last 0x0a byte before UTF-8 decode, including multi-byte chars and no-newline case', async () => {
    // Case 1: Exact 64 KiB -> NOT truncated
    // Pad on a comment line so it doesn't exceed 256-char rule line
    const exactLines: string[] = ['keep-exact.log'];
    while (
      Buffer.byteLength(`${exactLines.join('\n')}\n`, 'utf8') + 100 <
      MAX_IGNORE_FILE_BYTES
    ) {
      exactLines.push(`# ${'p'.repeat(90)}`);
    }
    const exactPrefix = `${exactLines.join('\n')}\n`;
    const exactRemaining =
      MAX_IGNORE_FILE_BYTES - Buffer.byteLength(exactPrefix, 'utf8');
    const exactBuf = Buffer.from(
      `${exactPrefix}#${'z'.repeat(exactRemaining - 1)}`,
      'utf8',
    );
    expect(exactBuf.length).toBe(MAX_IGNORE_FILE_BYTES);
    await fs.writeFile(path.join(workspaceDir, '.gitignore'), exactBuf);

    const exactMatcher = await loadWorkspaceIgnore(workspaceDir, {
      caseInsensitive: false,
    });
    expect(exactMatcher.truncated).toBe(false);
    expect(exactMatcher.isEntryIgnored('keep-exact.log', false)).toBe(true);

    // Case 2: > 64 KiB with multi-byte UTF-8 line straddling the 64 KiB boundary
    const prefixRule = 'before-cut.log\n';
    const paddingLine = `# ${'a'.repeat(100)}\n`;
    let bigText = prefixRule;
    while (
      Buffer.byteLength(bigText, 'utf8') + Buffer.byteLength(paddingLine, 'utf8') <
      MAX_IGNORE_FILE_BYTES - 10
    ) {
      bigText += paddingLine;
    }
    // Add a multi-byte UTF-8 line that straddles the 64 KiB boundary (must be dropped cleanly)
    bigText += '日本語ファイル-partial.log\nafter-cut.log\n';
    expect(Buffer.byteLength(bigText, 'utf8')).toBeGreaterThan(
      MAX_IGNORE_FILE_BYTES,
    );
    await fs.writeFile(path.join(workspaceDir, '.gitignore'), bigText, 'utf8');

    const truncatedMatcher = await loadWorkspaceIgnore(workspaceDir, {
      caseInsensitive: false,
    });
    expect(truncatedMatcher.truncated).toBe(true);
    expect(truncatedMatcher.isEntryIgnored('before-cut.log', false)).toBe(true);
    expect(
      truncatedMatcher.isEntryIgnored('日本語ファイル-partial.log', false),
    ).toBe(false);
    expect(truncatedMatcher.isEntryIgnored('after-cut.log', false)).toBe(false);

    // Case 3: > 64 KiB with NO 0x0a in first 64 KiB -> empty slice (0 rules)
    const noNewline = `${'a'.repeat(MAX_IGNORE_FILE_BYTES + 10)}\nnever-seen.log\n`;
    await fs.writeFile(path.join(workspaceDir, '.gitignore'), noNewline, 'utf8');

    const noNewlineMatcher = await loadWorkspaceIgnore(workspaceDir, {
      caseInsensitive: false,
    });
    expect(noNewlineMatcher.truncated).toBe(true);
    expect(noNewlineMatcher.isEntryIgnored('never-seen.log', false)).toBe(false);
  });

  it('uses TOCTOU-safe fs.open + handle.stat without pre-open fs.stat', async () => {
    await fs.writeFile(path.join(workspaceDir, '.gitignore'), '*.log\n', 'utf8');
    const statSpy = vi.spyOn(fs, 'stat');
    const openSpy = vi.spyOn(fs, 'open');

    try {
      const matcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      expect(matcher.isEntryIgnored('app.log', false)).toBe(true);
      expect(statSpy).not.toHaveBeenCalled();
      expect(openSpy).toHaveBeenCalled();
    } finally {
      statSpy.mockRestore();
      openSpy.mockRestore();
    }
  });

  it('safely skips non-file .gitignore (directory)', async () => {
    await fs.mkdir(path.join(workspaceDir, '.gitignore'));

    const matcher = await loadWorkspaceIgnore(workspaceDir, {
      caseInsensitive: false,
    });
    expect(matcher.truncated).toBe(false);
    expect(matcher.isEntryIgnored('dist', true)).toBe(true);
  });

  it('inspectWorkspaceTarget enforces lexical + realpath Layer 0 and containment', async () => {
    await fs.mkdir(path.join(workspaceDir, '.git'), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, '.git', 'HEAD'), 'ref: main\n');
    await fs.mkdir(path.join(workspaceDir, '.env'), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, '.env', 'creds.txt'), 'secret');
    await fs.writeFile(path.join(workspaceDir, '.env.example'), 'KEY=demo');
    await fs.mkdir(path.join(workspaceDir, 'dist'), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, 'dist', 'out.js'), 'export {};');

    const gitCheck = await inspectWorkspaceTarget(workspaceDir, '.git');
    expect(gitCheck.status).toBe('blocked');
    if (gitCheck.status === 'blocked') {
      expect(gitCheck.reason).toBe('security_blocked');
    }

    const envNested = await inspectWorkspaceTarget(
      workspaceDir,
      '.env/creds.txt',
    );
    expect(envNested.status).toBe('blocked');
    if (envNested.status === 'blocked') {
      expect(envNested.reason).toBe('security_blocked');
    }

    const escapeCheck = await inspectWorkspaceTarget(
      workspaceDir,
      '../outside',
    );
    expect(escapeCheck.status).toBe('blocked');
    if (escapeCheck.status === 'blocked') {
      expect(escapeCheck.reason).toBe('outside_workspace');
    }

    const missingCheck = await inspectWorkspaceTarget(
      workspaceDir,
      'does-not-exist.txt',
    );
    expect(missingCheck.status).toBe('missing');

    const envExample = await inspectWorkspaceTarget(
      workspaceDir,
      '.env.example',
    );
    expect(envExample.status).toBe('ok');

    const distDir = await inspectWorkspaceTarget(workspaceDir, 'dist');
    expect(distDir.status).toBe('ok');
  });

  it('rejects symlinked .gitignore escaping workspace or targeting Layer 0, and handles broken symlinks', async () => {
    const outsideIgnore = path.join(outsideDir, 'evil.gitignore');
    await fs.writeFile(outsideIgnore, '*.ts\n', 'utf8');

    const gitignorePath = path.join(workspaceDir, '.gitignore');
    const createdEscapeLink = await tryCreateSymlink(
      outsideIgnore,
      gitignorePath,
      'file',
    );
    if (createdEscapeLink) {
      const matcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      // Escaping .gitignore rules MUST NOT be loaded
      expect(matcher.isEntryIgnored('index.ts', false)).toBe(false);
      await fs.unlink(gitignorePath);
    }

    // Broken symlink .gitignore must not throw
    const createdBrokenLink = await tryCreateSymlink(
      path.join(workspaceDir, 'missing-target.gitignore'),
      gitignorePath,
      'file',
    );
    if (createdBrokenLink) {
      const matcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      expect(matcher.truncated).toBe(false);
      expect(matcher.isEntryIgnored('dist', true)).toBe(true);
      await fs.unlink(gitignorePath);
    }

    // Symlinked .gitignore targeting .env must be rejected via Layer 0 realpath check
    const envFile = path.join(workspaceDir, '.env');
    await fs.writeFile(envFile, '*.ts\n', 'utf8');
    const createdEnvIgnoreLink = await tryCreateSymlink(
      envFile,
      gitignorePath,
      'file',
    );
    if (createdEnvIgnoreLink) {
      const matcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      expect(matcher.isEntryIgnored('index.ts', false)).toBe(false);
      await fs.unlink(gitignorePath);
    }

    // Symlinked directory / junction to .git MUST be blocked by inspectWorkspaceTarget
    await fs.mkdir(path.join(workspaceDir, '.git'), { recursive: true });
    const gitLink = path.join(workspaceDir, 'git-link');
    const linkType: 'dir' | 'junction' =
      process.platform === 'win32' ? 'junction' : 'dir';
    const createdGitLink = await tryCreateSymlink(
      path.join(workspaceDir, '.git'),
      gitLink,
      linkType,
    );
    if (createdGitLink) {
      const check = await inspectWorkspaceTarget(workspaceDir, 'git-link');
      expect(check.status).toBe('blocked');
      if (check.status === 'blocked') {
        expect(check.reason).toBe('security_blocked');
      }
    }

    // Symlinked directory / junction to .env directory MUST block descendant via realpath
    await fs.mkdir(path.join(workspaceDir, 'nested', '.env'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspaceDir, 'nested', '.env', 'creds.txt'),
      'secret',
    );
    const envDirLink = path.join(workspaceDir, 'env-dir-link');
    const createdEnvDirLink = await tryCreateSymlink(
      path.join(workspaceDir, 'nested', '.env'),
      envDirLink,
      linkType,
    );
    if (createdEnvDirLink) {
      const check = await inspectWorkspaceTarget(
        workspaceDir,
        'env-dir-link/creds.txt',
      );
      expect(check.status).toBe('blocked');
      if (check.status === 'blocked') {
        expect(check.reason).toBe('security_blocked');
      }
    }

    // Symlinked file to .env/creds.txt MUST be blocked
    const secretFileLink = path.join(workspaceDir, 'secret.txt');
    const createdSecretLink = await tryCreateSymlink(
      path.join(workspaceDir, 'nested', '.env', 'creds.txt'),
      secretFileLink,
      'file',
    );
    if (createdSecretLink) {
      const check = await inspectWorkspaceTarget(workspaceDir, 'secret.txt');
      expect(check.status).toBe('blocked');
      if (check.status === 'blocked') {
        expect(check.reason).toBe('security_blocked');
      }
    }

    // Broken file symlink returns missing without throwing
    const brokenLink = path.join(workspaceDir, 'broken-link.txt');
    const createdBrokenFileLink = await tryCreateSymlink(
      path.join(workspaceDir, 'nonexistent.txt'),
      brokenLink,
      'file',
    );
    if (createdBrokenFileLink) {
      const check = await inspectWorkspaceTarget(
        workspaceDir,
        'broken-link.txt',
      );
      expect(check.status).toBe('missing');
    }

    // Broken junction (directory symlink) returns missing without throwing
    const missingDirTarget = path.join(workspaceDir, 'temp-dir-to-delete');
    await fs.mkdir(missingDirTarget);
    const brokenDirLink = path.join(workspaceDir, 'broken-dir-link');
    const createdBrokenDirLink = await tryCreateSymlink(
      missingDirTarget,
      brokenDirLink,
      linkType,
    );
    await fs.rmdir(missingDirTarget);
    if (createdBrokenDirLink) {
      const check = await inspectWorkspaceTarget(
        workspaceDir,
        'broken-dir-link',
      );
      expect(check.status).toBe('missing');
    }

    // Escaping directory junction is blocked
    const outsideLink = path.join(workspaceDir, 'escape-dir');
    const createdOutsideDirLink = await tryCreateSymlink(
      outsideDir,
      outsideLink,
      linkType,
    );
    if (createdOutsideDirLink) {
      const check = await inspectWorkspaceTarget(workspaceDir, 'escape-dir');
      expect(check.status).toBe('blocked');
      if (check.status === 'blocked') {
        expect(check.reason).toBe('outside_workspace');
      }
    }
  });

  it('deterministically rejects realpath-resolved .gitignore escape and Layer 0 targets without calling fs.open', async () => {
    const gitignorePath = path.join(workspaceDir, '.gitignore');
    await fs.writeFile(gitignorePath, '*.ts\n', 'utf8');
    const realWorkspace = await fs.realpath(workspaceDir);

    const originalRealpath = fs.realpath.bind(fs);

    // Case 1: realpath resolves .gitignore outside workspace
    const realpathSpy = vi
      .spyOn(fs, 'realpath')
      .mockImplementation(async (p) => {
        if (path.resolve(String(p)) === path.resolve(gitignorePath)) {
          return path.join(outsideDir, 'evil.gitignore');
        }
        return originalRealpath(p);
      });
    const openSpy = vi.spyOn(fs, 'open');

    try {
      const escapeMatcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      expect(escapeMatcher.isEntryIgnored('app.ts', false)).toBe(false);
      expect(openSpy).not.toHaveBeenCalled();

      // Case 2: realpath resolves .gitignore to .env inside workspace
      realpathSpy.mockImplementation(async (p) => {
        if (path.resolve(String(p)) === path.resolve(gitignorePath)) {
          return path.join(realWorkspace, '.env');
        }
        return originalRealpath(p);
      });
      const envMatcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      expect(envMatcher.isEntryIgnored('app.ts', false)).toBe(false);
      expect(openSpy).not.toHaveBeenCalled();

      // Case 3: realpath resolves .gitignore to .git/config inside workspace
      realpathSpy.mockImplementation(async (p) => {
        if (path.resolve(String(p)) === path.resolve(gitignorePath)) {
          return path.join(realWorkspace, '.git', 'config');
        }
        return originalRealpath(p);
      });
      const gitMatcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      expect(gitMatcher.isEntryIgnored('app.ts', false)).toBe(false);
      expect(openSpy).not.toHaveBeenCalled();

      // Case 4: realpath throws ENOENT (broken symlink) -> skipped safely
      realpathSpy.mockImplementation(async (p) => {
        if (path.resolve(String(p)) === path.resolve(gitignorePath)) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return originalRealpath(p);
      });
      const brokenMatcher = await loadWorkspaceIgnore(workspaceDir, {
        caseInsensitive: false,
      });
      expect(brokenMatcher.isEntryIgnored('app.ts', false)).toBe(false);
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      realpathSpy.mockRestore();
      openSpy.mockRestore();
    }
  });
});
