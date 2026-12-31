import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import { compileGlob } from './glob-matcher.js';
import { inspectWorkspaceTarget, loadWorkspaceIgnore } from './workspace-ignore.js';

const DEFAULT_MAX_RESULTS = 100;
const MAX_RESULTS_LIMIT = 200;
const MAX_ENTRIES_SCANNED = 5000;
const MAX_SCAN_MS = 5000;

type StopReason = 'maxResults' | 'maxEntries' | 'maxTime';

export interface CreateGlobToolOptions {
  now?: () => number;
}

function toPosixRelative(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

function compareCodepoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function formatTruncationFooter(reason: StopReason, maxResults: number): string {
  switch (reason) {
    case 'maxResults':
      return `\n... [glob truncated: reached maxResults limit (${maxResults})]`;
    case 'maxEntries':
      return `\n... [glob truncated: reached max entries limit (${MAX_ENTRIES_SCANNED})]`;
    case 'maxTime':
      return `\n... [glob truncated: reached max scan time (${MAX_SCAN_MS}ms)]`;
  }
}

/** Creates a workspace-bounded recursive file-pattern search tool with injectable clock. */
export function createGlobTool(options: CreateGlobToolOptions = {}): Tool {
  const now = options.now ?? (() => Date.now());

  return {
    definition: {
      name: 'glob',
      description:
        'Find workspace files matching a POSIX glob pattern (*, ?, **, flat {a,b}), respecting .gitignore/.taktignore and excluding .git and protected .env files.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description:
              'Non-empty POSIX glob pattern relative to "path" (supports *, ?, **, and flat {a,b}).',
          },
          path: {
            type: 'string',
            description:
              'Optional directory path relative to workspace root (default ".").',
          },
          maxResults: {
            type: 'integer',
            description:
              'Maximum number of matching file paths to return (1-200, default 100).',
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
      if (typeof args.pattern !== 'string') {
        return {
          ok: false,
          output: 'Error: "pattern" must be a non-empty string.',
        };
      }

      const compiled = compileGlob(args.pattern);
      if (!compiled.ok) {
        return { ok: false, output: compiled.error };
      }
      const matcher = compiled.value;

      if (args.path !== undefined && typeof args.path !== 'string') {
        return { ok: false, output: 'Error: "path" must be a string.' };
      }
      const rawPath = args.path;
      const targetPath = rawPath && rawPath.length > 0 ? rawPath : '.';

      let maxResults = DEFAULT_MAX_RESULTS;
      if (args.maxResults !== undefined) {
        if (
          typeof args.maxResults !== 'number' ||
          !Number.isFinite(args.maxResults) ||
          args.maxResults < 1
        ) {
          return {
            ok: false,
            output: 'Error: "maxResults" must be a finite number >= 1.',
          };
        }
        maxResults = Math.min(Math.floor(args.maxResults), MAX_RESULTS_LIMIT);
      }

      const resolvedRoot = path.resolve(ctx.workspaceRoot);
      let realRoot: string | undefined;
      try {
        realRoot = await fs.realpath(resolvedRoot);
      } catch {
        realRoot = undefined;
      }

      const startInspection = await inspectWorkspaceTarget(
        resolvedRoot,
        targetPath,
        realRoot,
      );
      if (startInspection.status === 'blocked') {
        return { ok: false, output: `Error: ${startInspection.error}` };
      }
      if (startInspection.status === 'missing') {
        return {
          ok: false,
          output: `Error: Path "${targetPath}" does not exist.`,
        };
      }
      const startDir = startInspection.resolvedPath;

      let startStats;
      try {
        startStats = await fs.stat(startDir);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, output: `Error: ${message}` };
      }

      if (!startStats.isDirectory()) {
        return {
          ok: false,
          output: `Error: "${targetPath}" is not a directory.`,
        };
      }

      let rootEntries: Dirent[];
      try {
        rootEntries = await fs.readdir(startDir, { withFileTypes: true });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, output: `Error: ${message}` };
      }

      const ignoreMatcher = await loadWorkspaceIgnore(resolvedRoot);

      const startTime = now();
      const matches: string[] = [];
      let entriesScanned = 0;
      let stopReason: StopReason | null = null;

      const tryMatchFile = (filePath: string, relPosix: string): void => {
        const relToStart = toPosixRelative(startDir, filePath);
        if (!matcher.matches(relToStart)) {
          return;
        }
        matches.push(relPosix);
        if (matches.length >= maxResults) {
          stopReason = 'maxResults';
        }
      };

      const processEntries = async (
        currentDir: string,
        entries: Dirent[],
      ): Promise<void> => {
        entries.sort((a, b) => compareCodepoints(a.name, b.name));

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
            if (entriesScanned >= MAX_ENTRIES_SCANNED) {
              stopReason = 'maxEntries';
              return;
            }
            entriesScanned += 1;

            try {
              const entryInspection = await inspectWorkspaceTarget(
                resolvedRoot,
                fullPath,
                realRoot,
              );
              if (entryInspection.status !== 'ok') {
                continue;
              }
              const safePath = entryInspection.resolvedPath;
              const stats = await fs.stat(safePath);
              if (!stats.isFile()) {
                continue;
              }
              tryMatchFile(safePath, toPosixRelative(resolvedRoot, safePath));
            } catch {
              continue;
            }
            continue;
          }

          if (entry.isDirectory()) {
            if (ignoreMatcher.isEntryIgnored(relPosix, true)) {
              continue;
            }
            if (entriesScanned >= MAX_ENTRIES_SCANNED) {
              stopReason = 'maxEntries';
              return;
            }
            entriesScanned += 1;

            if (now() - startTime >= MAX_SCAN_MS) {
              stopReason = 'maxTime';
              return;
            }
            let childEntries: Dirent[];
            try {
              childEntries = await fs.readdir(fullPath, { withFileTypes: true });
            } catch {
              continue;
            }
            await processEntries(fullPath, childEntries);
            continue;
          }

          if (ignoreMatcher.isEntryIgnored(relPosix, false)) {
            continue;
          }
          if (entriesScanned >= MAX_ENTRIES_SCANNED) {
            stopReason = 'maxEntries';
            return;
          }
          entriesScanned += 1;

          try {
            if (!entry.isFile()) {
              const stats = await fs.stat(fullPath);
              if (!stats.isFile()) {
                continue;
              }
            }
            tryMatchFile(fullPath, relPosix);
          } catch {
            continue;
          }
        }
      };

      await processEntries(startDir, rootEntries);
      matches.sort(compareCodepoints);

      const baseOutput =
        matches.length > 0 ? matches.join('\n') : '(no matching files found)';

      if (stopReason !== null) {
        return {
          ok: true,
          truncated: true,
          output: `${baseOutput}${formatTruncationFooter(stopReason, maxResults)}`,
        };
      }

      return {
        ok: true,
        output: baseOutput,
      };
    },
  };
}

/** Workspace-bounded recursive file-pattern search tool. */
export const globTool: Tool = createGlobTool();
