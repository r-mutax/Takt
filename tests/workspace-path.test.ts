import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isProtectedEnvFile,
  resolveContainedPath,
  resolveWorkspacePath,
} from '../src/tools/workspace-path.js';

describe('resolveContainedPath', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-contain-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('resolves relative paths and "." inside rootDir', () => {
    expect(resolveContainedPath(tmpDir, '.')).toBe(path.resolve(tmpDir));
    expect(resolveContainedPath(tmpDir, 'nested/file.txt')).toBe(
      path.join(path.resolve(tmpDir), 'nested', 'file.txt'),
    );
  });

  it('rejects empty strings and NUL bytes in rootDir or targetPath', () => {
    expect(() => resolveContainedPath('', 'file.txt')).toThrow(
      /invalid root/i,
    );
    expect(() => resolveContainedPath('   ', 'file.txt')).toThrow(
      /invalid root/i,
    );
    expect(() => resolveContainedPath('bad\0root', 'file.txt')).toThrow(
      /invalid root/i,
    );
    expect(() => resolveContainedPath(tmpDir, '')).toThrow(/invalid target/i);
    expect(() => resolveContainedPath(tmpDir, '   ')).toThrow(/invalid target/i);
    expect(() => resolveContainedPath(tmpDir, 'bad\0path.txt')).toThrow(
      /invalid target/i,
    );
  });

  it('blocks lexical traversal and sibling prefix tricks', () => {
    expect(() => resolveContainedPath(tmpDir, '../escape.txt')).toThrow(
      /escapes/i,
    );
    const sibling = path.join(`${tmpDir}-sibling`, 'secret.txt');
    expect(() => resolveContainedPath(tmpDir, sibling)).toThrow(/escapes/i);
  });

  it('handles Windows drive letter and path casing consistently', () => {
    if (process.platform !== 'win32') {
      return;
    }
    const upperRoot = tmpDir.toUpperCase();
    const lowerTarget = path.join(tmpDir.toLowerCase(), 'sub', 'file.md');
    expect(resolveContainedPath(upperRoot, lowerTarget).toLowerCase()).toBe(
      lowerTarget.toLowerCase(),
    );
  });

  it('blocks symlink escapes outside rootDir while allowing in-root symlinks', async () => {
    const outsideDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'takt-contain-out-'),
    );
    const insideTargetDir = path.join(tmpDir, 'real-inside');
    await fs.mkdir(insideTargetDir, { recursive: true });
    await fs.writeFile(path.join(insideTargetDir, 'ok.txt'), 'ok', 'utf8');
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8');

    try {
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      try {
        await fs.symlink(
          outsideDir,
          path.join(tmpDir, 'escape-link'),
          linkType,
        );
        expect(() =>
          resolveContainedPath(tmpDir, 'escape-link/secret.txt'),
        ).toThrow(/escapes/i);
        expect(() =>
          resolveContainedPath(tmpDir, 'escape-link/new-child/file.txt'),
        ).toThrow(/escapes/i);

        await fs.symlink(
          insideTargetDir,
          path.join(tmpDir, 'inside-link'),
          linkType,
        );
        expect(resolveContainedPath(tmpDir, 'inside-link/ok.txt')).toBe(
          path.join(path.resolve(tmpDir), 'inside-link', 'ok.txt'),
        );
      } catch (error: unknown) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (code !== 'EPERM') {
          throw error;
        }
      }
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects realpath escape detected via fs.realpathSync even without OS symlinks', async () => {
    const insideFile = path.join(tmpDir, 'link.txt');
    await fs.writeFile(insideFile, 'ok', 'utf8');
    const outsideDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'takt-contain-mock-'),
    );
    try {
      const origRealpath = fsSync.realpathSync.bind(fsSync);
      const resolvedInside = path.resolve(insideFile);
      vi.spyOn(fsSync, 'realpathSync').mockImplementation(((
        p: fsSync.PathLike,
      ) => {
        if (path.resolve(String(p)) === resolvedInside) {
          return path.join(outsideDir, 'escaped.txt');
        }
        return origRealpath(p);
      }) as typeof fsSync.realpathSync);

      expect(() => resolveContainedPath(tmpDir, 'link.txt')).toThrow(
        /escapes/i,
      );
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});

describe('resolveWorkspacePath & isProtectedEnvFile', () => {
  it('preserves workspace escape error message for resolveWorkspacePath', () => {
    const root = path.resolve('workspace-root');
    expect(() => resolveWorkspacePath(root, '../outside.txt')).toThrow(
      /escapes workspace root/i,
    );
  });

  it('identifies protected .env files while allowing .env.example and .env.sample', () => {
    expect(isProtectedEnvFile('.env')).toBe(true);
    expect(isProtectedEnvFile('dir/.env.local')).toBe(true);
    expect(isProtectedEnvFile('.env.example')).toBe(false);
    expect(isProtectedEnvFile('.env.sample')).toBe(false);
  });
});
