import fs from 'node:fs/promises';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import { inspectWorkspaceTarget, loadWorkspaceIgnore } from './workspace-ignore.js';

const DEFAULT_MAX_MATCHES = 50;
const MAX_MATCHES_LIMIT = 100;
const MAX_FILE_BYTES = 512 * 1024;
const BINARY_CHECK_BYTES = 8192;
const MAX_LINE_LENGTH = 2000;
const MAX_SNIPPET_CHARS = 200;
const MAX_REGEX_LENGTH = 256;
const MAX_FILES_SCANNED = 2000;
const MAX_SCAN_MS = 5000;

type StopReason = 'maxMatches' | 'maxFiles' | 'maxTime';

export interface CreateGrepToolOptions {
  now?: () => number;
}

function toPosixRelative(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

function isBinaryBuffer(buf: Buffer): boolean {
  return buf.subarray(0, BINARY_CHECK_BYTES).includes(0);
}

function formatSnippet(line: string): string {
  if (line.length <= MAX_SNIPPET_CHARS) {
    return line;
  }
  return `${line.slice(0, MAX_SNIPPET_CHARS - 3)}...`;
}

function formatTruncationFooter(reason: StopReason, maxMatches: number): string {
  switch (reason) {
    case 'maxMatches':
      return `\n... [search truncated: reached maxMatches limit (${maxMatches})]`;
    case 'maxFiles':
      return `\n... [search truncated: reached max files limit (${MAX_FILES_SCANNED})]`;
    case 'maxTime':
      return `\n... [search truncated: reached max scan time (${MAX_SCAN_MS}ms)]`;
  }
}

function buildMatcher(
  pattern: string,
  isRegex: boolean,
  ignoreCase: boolean,
): { ok: true; matchesLine: (line: string) => boolean } | { ok: false; error: string } {
  if (!isRegex) {
    const needle = ignoreCase ? pattern.toLowerCase() : pattern;
    return {
      ok: true,
      matchesLine: (line: string): boolean => {
        const haystack = ignoreCase ? line.toLowerCase() : line;
        return haystack.includes(needle);
      },
    };
  }

  if (pattern.length > MAX_REGEX_LENGTH) {
    return {
      ok: false,
      error: `Error: Regex "pattern" exceeds maximum length of ${MAX_REGEX_LENGTH} characters.`,
    };
  }

  if (/\\[1-9]/.test(pattern)) {
    return {
      ok: false,
      error: 'Error: Numeric backreferences (\\1-\\9) are not allowed in regex "pattern".',
    };
  }

  try {
    const regex = new RegExp(pattern, ignoreCase ? 'i' : '');
    return {
      ok: true,
      matchesLine: (line: string): boolean => regex.test(line),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: `Error: Invalid regular expression: ${message}`,
    };
  }
}

/** Creates a workspace-bounded recursive text search tool with injectable clock. */
export function createGrepTool(options: CreateGrepToolOptions = {}): Tool {
  const now = options.now ?? (() => Date.now());

  return {
    definition: {
      name: 'grep',
      description:
        'Search workspace text files for a literal string or regular expression, returning sorted file:line: snippet matches.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Non-empty search pattern.',
          },
          path: {
            type: 'string',
            description:
              'Optional file or directory path relative to workspace root (default ".").',
          },
          isRegex: {
            type: 'boolean',
            description:
              'Treat pattern as a regular expression instead of literal text (default false).',
          },
          ignoreCase: {
            type: 'boolean',
            description: 'Perform case-insensitive matching (default false).',
          },
          maxMatches: {
            type: 'integer',
            description:
              'Maximum number of matches to return (1-100, default 50).',
          },
        },
        required: ['pattern'],
      },
    },
    capability: 'read',
    requiresConfirmation: false,

    async execute(
      args: Record<string, unknown>,
      ctx: ToolContext,
    ): Promise<ToolResult> {
      if (typeof args.pattern !== 'string' || args.pattern.length === 0) {
        return {
          ok: false,
          output: 'Error: "pattern" must be a non-empty string.',
        };
      }
      const pattern = args.pattern;

      if (args.path !== undefined && typeof args.path !== 'string') {
        return { ok: false, output: 'Error: "path" must be a string.' };
      }
      const rawPath = args.path;
      const targetPath = rawPath && rawPath.length > 0 ? rawPath : '.';

      if (args.isRegex !== undefined && typeof args.isRegex !== 'boolean') {
        return { ok: false, output: 'Error: "isRegex" must be a boolean.' };
      }
      const isRegex = args.isRegex ?? false;

      if (args.ignoreCase !== undefined && typeof args.ignoreCase !== 'boolean') {
        return { ok: false, output: 'Error: "ignoreCase" must be a boolean.' };
      }
      const ignoreCase = args.ignoreCase ?? false;

      let maxMatches = DEFAULT_MAX_MATCHES;
      if (args.maxMatches !== undefined) {
        if (
          typeof args.maxMatches !== 'number' ||
          !Number.isFinite(args.maxMatches) ||
          args.maxMatches < 1
        ) {
          return {
            ok: false,
            output: 'Error: "maxMatches" must be a finite number >= 1.',
          };
        }
        maxMatches = Math.min(Math.floor(args.maxMatches), MAX_MATCHES_LIMIT);
      }

      const matcherResult = buildMatcher(pattern, isRegex, ignoreCase);
      if (!matcherResult.ok) {
        return { ok: false, output: matcherResult.error };
      }
      const { matchesLine } = matcherResult;

      const resolvedRoot = path.resolve(ctx.workspaceRoot);
      let realRoot: string | undefined;
      try {
        realRoot = await fs.realpath(resolvedRoot);
      } catch {
        realRoot = undefined;
      }

      const targetInspection = await inspectWorkspaceTarget(
        resolvedRoot,
        targetPath,
        realRoot,
      );
      if (targetInspection.status === 'blocked') {
        return { ok: false, output: `Error: ${targetInspection.error}` };
      }
      if (targetInspection.status === 'missing') {
        return {
          ok: false,
          output: `Error: Path "${targetPath}" does not exist.`,
        };
      }
      const resolvedTarget = targetInspection.resolvedPath;

      let targetStats;
      try {
        targetStats = await fs.stat(resolvedTarget);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, output: `Error: ${message}` };
      }

      const ignoreMatcher = await loadWorkspaceIgnore(resolvedRoot);

      const startTime = now();
      const matches: string[] = [];
      let filesScanned = 0;
      let stopReason: StopReason | null = null;

      const scanContent = (relPath: string, content: string): void => {
        const lines = content.split(/\r\n|\r|\n/);
        for (let i = 0; i < lines.length; i += 1) {
          if (i > 0 && (i & 255) === 0 && now() - startTime >= MAX_SCAN_MS) {
            stopReason = 'maxTime';
            return;
          }
          const rawLine = lines[i] ?? '';
          const boundedLine =
            rawLine.length > MAX_LINE_LENGTH
              ? rawLine.slice(0, MAX_LINE_LENGTH)
              : rawLine;
          if (matchesLine(boundedLine)) {
            matches.push(`${relPath}:${i + 1}: ${formatSnippet(boundedLine)}`);
            if (matches.length >= maxMatches) {
              stopReason = 'maxMatches';
              return;
            }
          }
        }
      };

      if (!targetStats.isDirectory()) {
        if (!targetStats.isFile()) {
          return {
            ok: false,
            output: `Error: "${targetPath}" is not a regular file or directory.`,
          };
        }
        if (targetStats.size > MAX_FILE_BYTES) {
          return {
            ok: false,
            output: `Error: "${targetPath}" exceeds maximum searchable file size (${MAX_FILE_BYTES} bytes).`,
          };
        }

        let buf: Buffer;
        try {
          buf = await fs.readFile(resolvedTarget);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          return { ok: false, output: `Error: ${message}` };
        }

        if (buf.length > MAX_FILE_BYTES) {
          return {
            ok: false,
            output: `Error: "${targetPath}" exceeds maximum searchable file size (${MAX_FILE_BYTES} bytes).`,
          };
        }
        if (isBinaryBuffer(buf)) {
          return {
            ok: false,
            output: `Error: "${targetPath}" appears to be a binary file.`,
          };
        }

        scanContent(toPosixRelative(resolvedRoot, resolvedTarget), buf.toString('utf8'));
      } else {
        const tryScanFile = async (
          filePath: string,
          relPosix: string,
        ): Promise<void> => {
          let buf: Buffer;
          try {
            const stats = await fs.stat(filePath);
            if (!stats.isFile() || stats.size > MAX_FILE_BYTES) {
              return;
            }
            if (filesScanned >= MAX_FILES_SCANNED) {
              stopReason = 'maxFiles';
              return;
            }
            filesScanned += 1;
            buf = await fs.readFile(filePath);
          } catch {
            return;
          }

          if (buf.length > MAX_FILE_BYTES || isBinaryBuffer(buf)) {
            return;
          }

          scanContent(relPosix, buf.toString('utf8'));
        };

        const traverseDir = async (currentDir: string): Promise<void> => {
          if (stopReason !== null) {
            return;
          }
          if (now() - startTime >= MAX_SCAN_MS) {
            stopReason = 'maxTime';
            return;
          }

          let entries;
          try {
            entries = await fs.readdir(currentDir, { withFileTypes: true });
          } catch {
            return;
          }

          entries.sort((a, b) =>
            a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
          );

          for (const entry of entries) {
            if (stopReason !== null) {
              return;
            }
            if (now() - startTime >= MAX_SCAN_MS) {
              stopReason = 'maxTime';
              return;
            }

            const fullPath = path.join(currentDir, entry.name);
            const relPosix = toPosixRelative(resolvedRoot, fullPath);

            // Check symlink before directory so symlinked dirs and Windows junctions never recurse.
            if (entry.isSymbolicLink()) {
              if (ignoreMatcher.isEntryIgnored(relPosix, false)) {
                continue;
              }
              const entryInspection = await inspectWorkspaceTarget(
                resolvedRoot,
                fullPath,
                realRoot,
              );
              if (entryInspection.status !== 'ok') {
                continue;
              }
              await tryScanFile(
                entryInspection.resolvedPath,
                toPosixRelative(resolvedRoot, entryInspection.resolvedPath),
              );
              continue;
            }

            if (entry.isDirectory()) {
              if (ignoreMatcher.isEntryIgnored(relPosix, true)) {
                continue;
              }
              await traverseDir(fullPath);
              continue;
            }

            if (ignoreMatcher.isEntryIgnored(relPosix, false)) {
              continue;
            }
            await tryScanFile(fullPath, relPosix);
          }
        };

        await traverseDir(resolvedTarget);
      }

      const baseOutput =
        matches.length > 0 ? matches.join('\n') : '(no matches found)';

      if (stopReason !== null) {
        return {
          ok: true,
          truncated: true,
          output: `${baseOutput}${formatTruncationFooter(stopReason, maxMatches)}`,
        };
      }

      return {
        ok: true,
        output: baseOutput,
      };
    },
  };
}

/** Workspace-bounded recursive text search tool. */
export const grepTool: Tool = createGrepTool();
