import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_ENV_FILES = new Set(['.env.example', '.env.sample']);

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const isWin32 = process.platform === 'win32';
  const comparableRoot = isWin32 ? rootPath.toLowerCase() : rootPath;
  const comparableCandidate = isWin32
    ? candidatePath.toLowerCase()
    : candidatePath;

  const rootWithSep = comparableRoot.endsWith(path.sep)
    ? comparableRoot
    : `${comparableRoot}${path.sep}`;

  return (
    comparableCandidate === comparableRoot ||
    comparableCandidate.startsWith(rootWithSep)
  );
}

/**
 * Resolves the realpath of `targetPath` if it exists, or resolves the deepest
 * existing ancestor via `fs.realpathSync` and re-appends non-existent segments.
 */
function resolveRealCandidate(targetPath: string): string {
  const trailingSegments: string[] = [];
  let probe = targetPath;

  while (true) {
    try {
      const realProbe = fs.realpathSync(probe);
      return trailingSegments.length === 0
        ? realProbe
        : path.join(realProbe, ...trailingSegments);
    } catch (error: unknown) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error;
      }
      const parent = path.dirname(probe);
      if (parent === probe) {
        return targetPath;
      }
      trailingSegments.unshift(path.basename(probe));
      probe = parent;
    }
  }
}

/**
 * Returns true if the given basename or file path refers to a protected `.env`
 * entry (excluding `.env.example` and `.env.sample`).
 */
export function isProtectedEnvBasename(basename: string): boolean {
  const base = path.basename(basename).toLowerCase();
  if (base === '.env') {
    return true;
  }
  return base.startsWith('.env.') && !ALLOWED_ENV_FILES.has(base);
}

/**
 * Returns true if `filePath` or its symlink-resolved target refers to a
 * protected `.env` file (excluding `.env.example` and `.env.sample`).
 */
export function isProtectedEnvFile(filePath: string): boolean {
  if (isProtectedEnvBasename(filePath)) {
    return true;
  }
  try {
    const realTarget = resolveRealCandidate(path.resolve(filePath));
    return isProtectedEnvBasename(realTarget);
  } catch {
    return false;
  }
}

/**
 * Resolves `targetPath` relative to `rootDir` and ensures both the
 * lexical path and any symlink-resolved target stay strictly within `rootDir`.
 */
export function resolveContainedPath(
  rootDir: string,
  targetPath: string,
): string {
  if (
    typeof rootDir !== 'string' ||
    rootDir.trim() === '' ||
    rootDir.includes('\0')
  ) {
    throw new Error('Invalid root directory');
  }
  if (
    typeof targetPath !== 'string' ||
    targetPath.trim() === '' ||
    targetPath.includes('\0')
  ) {
    throw new Error('Invalid target path');
  }

  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, targetPath);

  if (!isWithinRoot(resolvedRoot, resolvedTarget)) {
    throw new Error(
      `Access denied: path "${targetPath}" escapes containment root`,
    );
  }

  if (fs.existsSync(resolvedRoot)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = resolveRealCandidate(resolvedTarget);
    if (!isWithinRoot(realRoot, realTarget)) {
      throw new Error(
        `Access denied: path "${targetPath}" escapes containment root`,
      );
    }
  }

  return resolvedTarget;
}

/**
 * Resolves `targetPath` relative to `workspaceRoot` and ensures both the
 * lexical path and any symlink-resolved target stay strictly within `workspaceRoot`.
 */
export function resolveWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
): string {
  try {
    return resolveContainedPath(workspaceRoot, targetPath);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.startsWith('Access denied:')) {
      throw new Error(
        `Access denied: path "${targetPath}" escapes workspace root`,
      );
    }
    throw error;
  }
}
