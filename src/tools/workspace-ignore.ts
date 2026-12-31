import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_PATTERN_LENGTH,
  matchSegment,
  matchSegments,
} from './glob-matcher.js';
import {
  isProtectedEnvBasename,
  resolveContainedPath,
} from './workspace-path.js';

export const MAX_IGNORE_FILE_BYTES = 64 * 1024;
export const MAX_IGNORE_RULES = 500;
export { MAX_PATTERN_LENGTH };

const BASELINE_IGNORED_SEGMENTS = ['node_modules', 'dist'] as const;

export interface WorkspaceIgnoreOptions {
  /** Defaults to `process.platform === 'win32'`. */
  caseInsensitive?: boolean;
}

export interface WorkspaceIgnoreSources {
  gitignore?: string;
  taktignore?: string;
  /** Internal/test metadata flag propagated from bounded file loading. */
  truncated?: boolean;
}

export interface WorkspaceIgnoreMatcher {
  /** Layer 0 immutable check: true if any segment is `.git` or protected `.env*`. */
  isSecurityBlocked(relPosix: string): boolean;
  /** Evaluates Layer 0 then Layers 1-3 (last-matching-rule wins) for a single entry. */
  isEntryIgnored(relPosix: string, isDir: boolean): boolean;
  /** Evaluates ancestors top-down via `isEntryIgnored(ancestor, true)`, then the entry itself. */
  isIgnored(relPosix: string, isDir: boolean): boolean;
  /** Internal/test metadata only (never expose in tool output). */
  readonly truncated: boolean;
}

export type WorkspaceTargetInspection =
  | {
      status: 'ok';
      resolvedPath: string;
      realPath: string;
      lexicalRelPosix: string;
      realRelPosix: string;
    }
  | {
      status: 'missing';
      resolvedPath: string;
      lexicalRelPosix: string;
    }
  | {
      status: 'blocked';
      reason: 'outside_workspace' | 'security_blocked';
      error: string;
    };

interface CompiledIgnoreRule {
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  /** Single segment when `anchored === false`; path segments when `anchored === true`. */
  segments: readonly string[];
}

function getErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    return String((error as { code?: unknown }).code);
  }
  return '';
}

function trimTrailingSpacesAndTabs(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) {
    end -= 1;
  }
  return end === line.length ? line : line.slice(0, end);
}

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

function splitRelativePosixSegments(relPosix: string): string[] {
  if (relPosix.length === 0 || relPosix === '.') {
    return [];
  }

  let normalized = relPosix;
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }

  if (normalized.length === 0 || normalized === '.') {
    return [];
  }

  return normalized.split('/').filter((seg) => seg.length > 0 && seg !== '.');
}

function isRelativePathWithinRoot(relPath: string): boolean {
  if (relPath === '') {
    return true;
  }
  if (path.isAbsolute(relPath)) {
    return false;
  }
  return (
    relPath !== '..' &&
    !relPath.startsWith(`..${path.sep}`) &&
    !relPath.startsWith('../')
  );
}

function toRelativePosix(rootDir: string, targetPath: string): string {
  const rel = path.relative(rootDir, targetPath);
  if (rel === '' || rel === '.') {
    return '';
  }
  return path.sep === '/' ? rel : rel.split(path.sep).join('/');
}

/**
 * Returns true if a single path segment hits the immutable Layer 0 security floor
 * (`.git` case-insensitively or a protected `.env` basename).
 */
export function isSecurityBlockedSegment(segment: string): boolean {
  if (segment.length === 0) {
    return false;
  }
  if (segment.includes('\0')) {
    return true;
  }
  if (segment.toLowerCase() === '.git') {
    return true;
  }
  return isProtectedEnvBasename(segment);
}

/**
 * Layer 0 immutable security check: returns true if ANY segment of the relative
 * POSIX path is `.git` (case-insensitive) or a protected `.env` entry.
 */
export function isSecurityBlocked(relPosix: string): boolean {
  if (relPosix.includes('\0')) {
    return true;
  }
  const segments = splitRelativePosixSegments(relPosix);
  return segments.some((seg) => isSecurityBlockedSegment(seg));
}

function compileIgnoreLine(
  rawLine: string,
  caseInsensitive: boolean,
): CompiledIgnoreRule | null {
  if (rawLine.includes('\0') || rawLine.length > MAX_PATTERN_LENGTH) {
    return null;
  }

  const trimmed = trimTrailingSpacesAndTabs(rawLine);
  if (trimmed.length === 0 || trimmed.startsWith('#')) {
    return null;
  }

  let negated = false;
  let body = trimmed;
  if (body.startsWith('!')) {
    negated = true;
    body = body.slice(1);
  }
  if (body.length === 0) {
    return null;
  }

  let dirOnly = false;
  if (body.endsWith('/')) {
    dirOnly = true;
    body = body.slice(0, -1);
  }
  if (body.length === 0) {
    return null;
  }

  const hasLeadingSlash = body.startsWith('/');
  if (hasLeadingSlash) {
    body = body.slice(1);
  }
  if (body.length === 0) {
    return null;
  }

  // Treat backslashes literally on all platforms (including Windows).
  const hasInternalSlash = body.includes('/');
  const anchored = hasLeadingSlash || hasInternalSlash;
  const normalizedBody = caseInsensitive ? body.toLowerCase() : body;

  if (!anchored) {
    return {
      negated,
      dirOnly,
      anchored: false,
      segments: [normalizedBody],
    };
  }

  const rawSegments = normalizedBody.split('/');
  if (rawSegments.some((seg) => seg.length === 0)) {
    return null;
  }

  const collapsed: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '**' && collapsed[collapsed.length - 1] === '**') {
      continue;
    }
    collapsed.push(seg);
  }

  // Trailing `/**` matches descendants only (>= 1 segment), NOT the parent directory.
  if (collapsed[collapsed.length - 1] === '**') {
    collapsed.splice(collapsed.length - 1, 1, '*', '**');
  }

  return {
    negated,
    dirOnly,
    anchored: true,
    segments: collapsed,
  };
}

function parseIgnoreContent(
  content: string,
  maxRules: number,
  caseInsensitive: boolean,
): { rules: CompiledIgnoreRule[]; truncated: boolean } {
  if (content.length === 0) {
    return { rules: [], truncated: false };
  }

  const text = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const lines = splitLines(text);
  const rules: CompiledIgnoreRule[] = [];
  let truncated = false;

  for (const rawLine of lines) {
    const rule = compileIgnoreLine(rawLine, caseInsensitive);
    if (rule === null) {
      continue;
    }
    if (rules.length >= maxRules) {
      truncated = true;
      break;
    }
    rules.push(rule);
  }

  return { rules, truncated };
}

function createBaselineRules(caseInsensitive: boolean): CompiledIgnoreRule[] {
  return BASELINE_IGNORED_SEGMENTS.map((name) => ({
    negated: false,
    dirOnly: false,
    anchored: false,
    segments: [caseInsensitive ? name.toLowerCase() : name],
  }));
}

function matchesRule(
  rule: CompiledIgnoreRule,
  targetSegments: readonly string[],
  isDir: boolean,
): boolean {
  if (rule.dirOnly && !isDir) {
    return false;
  }

  if (!rule.anchored) {
    const leaf = targetSegments[targetSegments.length - 1];
    return leaf !== undefined && matchSegment(rule.segments[0]!, leaf);
  }

  return matchSegments(rule.segments, targetSegments);
}

/**
 * Creates a Zero-ReDoS 4-layer workspace ignore matcher from in-memory ignore file contents.
 */
export function createWorkspaceIgnoreMatcher(
  sources: WorkspaceIgnoreSources = {},
  options: WorkspaceIgnoreOptions = {},
): WorkspaceIgnoreMatcher {
  const caseInsensitive =
    options.caseInsensitive ?? process.platform === 'win32';

  const parsedTakt = parseIgnoreContent(
    sources.taktignore ?? '',
    MAX_IGNORE_RULES,
    caseInsensitive,
  );
  const remainingBudget = MAX_IGNORE_RULES - parsedTakt.rules.length;
  const parsedGit = parseIgnoreContent(
    sources.gitignore ?? '',
    remainingBudget,
    caseInsensitive,
  );

  const rules: readonly CompiledIgnoreRule[] = [
    ...createBaselineRules(caseInsensitive),
    ...parsedGit.rules,
    ...parsedTakt.rules,
  ];
  const truncated =
    Boolean(sources.truncated) || parsedTakt.truncated || parsedGit.truncated;

  function evaluatePreparedSegments(
    preparedSegments: readonly string[],
    isDir: boolean,
  ): boolean {
    let ignored = false;
    for (const rule of rules) {
      if (matchesRule(rule, preparedSegments, isDir)) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  }

  function isEntryIgnored(relPosix: string, isDir: boolean): boolean {
    if (isSecurityBlocked(relPosix)) {
      return true;
    }

    const segments = splitRelativePosixSegments(relPosix);
    if (segments.length === 0) {
      return false;
    }

    const prepared = caseInsensitive
      ? segments.map((seg) => seg.toLowerCase())
      : segments;
    return evaluatePreparedSegments(prepared, isDir);
  }

  function isIgnored(relPosix: string, isDir: boolean): boolean {
    if (isSecurityBlocked(relPosix)) {
      return true;
    }

    const segments = splitRelativePosixSegments(relPosix);
    if (segments.length === 0) {
      return false;
    }

    const prepared = caseInsensitive
      ? segments.map((seg) => seg.toLowerCase())
      : segments;

    // Evaluate ancestors top-down and short-circuit on the first ignored parent.
    for (let i = 1; i < prepared.length; i += 1) {
      if (evaluatePreparedSegments(prepared.slice(0, i), true)) {
        return true;
      }
    }

    return evaluatePreparedSegments(prepared, isDir);
  }

  return {
    isSecurityBlocked,
    isEntryIgnored,
    isIgnored,
    truncated,
  };
}

/**
 * Validates that `targetPath` stays within `workspaceRoot` and passes Layer 0
 * security checks on BOTH lexical and `realpath`-resolved relative segments.
 *
 * Returns `status: 'missing'` for non-existent paths and broken symlinks so
 * callers can fail explicit start paths or safely skip broken symlinks.
 */
export async function inspectWorkspaceTarget(
  workspaceRoot: string,
  targetPath: string,
  cachedRealRoot?: string,
): Promise<WorkspaceTargetInspection> {
  const resolvedRoot = path.resolve(workspaceRoot);

  let resolvedPath: string;
  try {
    resolvedPath = resolveContainedPath(resolvedRoot, targetPath);
  } catch (error: unknown) {
    return {
      status: 'blocked',
      reason: 'outside_workspace',
      error:
        error instanceof Error
          ? error.message
          : `Access denied: path "${targetPath}" escapes workspace root`,
    };
  }

  const lexicalRelPosix = toRelativePosix(resolvedRoot, resolvedPath);
  if (isSecurityBlocked(lexicalRelPosix)) {
    return {
      status: 'blocked',
      reason: 'security_blocked',
      error: `Access denied: path "${targetPath}" targets a protected ".git" or ".env" entry.`,
    };
  }

  let realRoot: string;
  if (cachedRealRoot !== undefined) {
    realRoot = cachedRealRoot;
  } else {
    try {
      realRoot = await fs.promises.realpath(resolvedRoot);
    } catch (error: unknown) {
      const code = getErrorCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return {
          status: 'missing',
          resolvedPath,
          lexicalRelPosix,
        };
      }
      return {
        status: 'blocked',
        reason: 'outside_workspace',
        error:
          error instanceof Error
            ? error.message
            : 'Unable to resolve workspace root.',
      };
    }
  }

  let realPath: string;
  try {
    realPath = await fs.promises.realpath(resolvedPath);
  } catch (error: unknown) {
    const code = getErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') {
      return {
        status: 'missing',
        resolvedPath,
        lexicalRelPosix,
      };
    }
    return {
      status: 'blocked',
      reason: 'security_blocked',
      error:
        error instanceof Error
          ? error.message
          : `Unable to resolve target path "${targetPath}".`,
    };
  }

  const realRel = path.relative(realRoot, realPath);
  if (!isRelativePathWithinRoot(realRel)) {
    return {
      status: 'blocked',
      reason: 'outside_workspace',
      error: `Access denied: path "${targetPath}" escapes workspace root`,
    };
  }

  const realRelPosix =
    realRel === '' || realRel === '.'
      ? ''
      : path.sep === '/'
        ? realRel
        : realRel.split(path.sep).join('/');

  if (isSecurityBlocked(realRelPosix)) {
    return {
      status: 'blocked',
      reason: 'security_blocked',
      error: `Access denied: path "${targetPath}" resolves to a protected ".git" or ".env" entry.`,
    };
  }

  return {
    status: 'ok',
    resolvedPath,
    realPath,
    lexicalRelPosix,
    realRelPosix,
  };
}

async function readBoundedIgnoreFile(
  resolvedRoot: string,
  realRoot: string | undefined,
  filename: string,
): Promise<{ content: string; truncated: boolean }> {
  const inspection = await inspectWorkspaceTarget(
    resolvedRoot,
    filename,
    realRoot,
  );
  if (inspection.status !== 'ok') {
    return { content: '', truncated: false };
  }

  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(inspection.realPath, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return { content: '', truncated: false };
    }

    const buf = Buffer.alloc(MAX_IGNORE_FILE_BYTES + 1);
    let totalRead = 0;
    while (totalRead < buf.length) {
      const { bytesRead } = await handle.read(
        buf,
        totalRead,
        buf.length - totalRead,
        null,
      );
      if (bytesRead === 0) {
        break;
      }
      totalRead += bytesRead;
    }

    let truncated = false;
    let slice: Buffer;
    if (totalRead > MAX_IGNORE_FILE_BYTES) {
      truncated = true;
      const bounded = buf.subarray(0, MAX_IGNORE_FILE_BYTES);
      const lastNewline = bounded.lastIndexOf(0x0a);
      slice =
        lastNewline === -1
          ? Buffer.alloc(0)
          : bounded.subarray(0, lastNewline);
    } else {
      slice = buf.subarray(0, totalRead);
    }

    let text = slice.toString('utf8');
    if (text.startsWith('\uFEFF')) {
      text = text.slice(1);
    }
    return { content: text, truncated };
  } catch {
    return { content: '', truncated: false };
  } finally {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
  }
}

/**
 * Loads root `.gitignore` and `.taktignore` from `workspaceRoot` with TOCTOU-safe
 * bounded reading and Layer 0 lexical + realpath checks.
 */
export async function loadWorkspaceIgnore(
  workspaceRoot: string,
  options: WorkspaceIgnoreOptions = {},
): Promise<WorkspaceIgnoreMatcher> {
  const resolvedRoot = path.resolve(workspaceRoot);
  let realRoot: string | undefined;
  try {
    realRoot = await fs.promises.realpath(resolvedRoot);
  } catch {
    realRoot = undefined;
  }

  const [gitignore, taktignore] = await Promise.all([
    readBoundedIgnoreFile(resolvedRoot, realRoot, '.gitignore'),
    readBoundedIgnoreFile(resolvedRoot, realRoot, '.taktignore'),
  ]);

  return createWorkspaceIgnoreMatcher(
    {
      gitignore: gitignore.content,
      taktignore: taktignore.content,
      truncated: gitignore.truncated || taktignore.truncated,
    },
    options,
  );
}
