import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import {
  type WorkspaceIgnoreMatcher,
  inspectWorkspaceTarget,
  loadWorkspaceIgnore,
} from './workspace-ignore.js';

const DEFAULT_MAX_DEPTH = 3;

function toPosixRelative(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

function compareCodepoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function collectEntries(
  rootDir: string,
  realRoot: string,
  currentDir: string,
  currentDepth: number,
  maxDepth: number,
  matcher: WorkspaceIgnoreMatcher,
  results: string[],
): Promise<void> {
  if (currentDepth > maxDepth) {
    return;
  }

  let entries: Dirent[];
  try {
    entries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = toPosixRelative(rootDir, fullPath);

    // Check symlink before directory so symlinked dirs and Windows junctions never recurse.
    if (entry.isSymbolicLink()) {
      const inspection = await inspectWorkspaceTarget(rootDir, relPath, realRoot);
      if (inspection.status !== 'ok') {
        continue;
      }

      try {
        const stats = await fs.stat(inspection.realPath);
        if (!stats.isFile()) {
          continue;
        }
      } catch {
        continue;
      }

      if (matcher.isEntryIgnored(inspection.lexicalRelPosix, false)) {
        continue;
      }

      results.push(inspection.lexicalRelPosix);
      continue;
    }

    let isDir = entry.isDirectory();
    if (!isDir && !entry.isFile()) {
      try {
        const stats = await fs.stat(fullPath);
        if (stats.isDirectory()) {
          isDir = true;
        } else if (!stats.isFile()) {
          continue;
        }
      } catch {
        continue;
      }
    }

    if (matcher.isEntryIgnored(relPath, isDir)) {
      continue;
    }

    if (isDir) {
      if (currentDepth < maxDepth) {
        await collectEntries(
          rootDir,
          realRoot,
          fullPath,
          currentDepth + 1,
          maxDepth,
          matcher,
          results,
        );
      } else {
        results.push(`${relPath}/`);
      }
    } else {
      results.push(relPath);
    }
  }
}

/** Lists files relative to the workspace root while respecting workspace ignore rules. */
export const listFilesTool: Tool = {
  definition: {
    name: 'list_files',
    description:
      'List files inside the workspace relative to workspace root, respecting .gitignore, .taktignore, and default ignores.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative directory path inside workspace (default ".").',
        },
        maxDepth: {
          type: 'integer',
          description: 'Maximum directory recursion depth (default 3).',
        },
      },
      required: [],
    },
  },
  capability: 'read',
  requiresConfirmation: false,

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const rawPath = args.path;
    if (rawPath !== undefined && typeof rawPath !== 'string') {
      return { ok: false, output: 'Error: "path" must be a string.' };
    }
    const targetPath = rawPath && rawPath.length > 0 ? rawPath : '.';

    let maxDepth = DEFAULT_MAX_DEPTH;
    if (args.maxDepth !== undefined) {
      if (
        typeof args.maxDepth !== 'number' ||
        !Number.isFinite(args.maxDepth) ||
        args.maxDepth < 0
      ) {
        return {
          ok: false,
          output: 'Error: "maxDepth" must be a non-negative integer.',
        };
      }
      maxDepth = Math.floor(args.maxDepth);
    }

    const resolvedRoot = path.resolve(ctx.workspaceRoot);
    const startInspection = await inspectWorkspaceTarget(resolvedRoot, targetPath);
    if (startInspection.status === 'blocked') {
      return { ok: false, output: startInspection.error };
    }
    if (startInspection.status === 'missing') {
      return {
        ok: false,
        output: `Error: Directory "${targetPath}" does not exist.`,
      };
    }

    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.stat(startInspection.realPath);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, output: `Error: ${message}` };
    }
    if (!stats.isDirectory()) {
      return {
        ok: false,
        output: `Error: "${targetPath}" is not a directory.`,
      };
    }

    const realRoot =
      startInspection.realRelPosix === ''
        ? startInspection.realPath
        : await fs.realpath(resolvedRoot);
    const matcher = await loadWorkspaceIgnore(resolvedRoot);

    const results: string[] = [];
    await collectEntries(
      resolvedRoot,
      realRoot,
      startInspection.resolvedPath,
      1,
      maxDepth,
      matcher,
      results,
    );
    results.sort(compareCodepoints);

    return {
      ok: true,
      output: results.length > 0 ? results.join('\n') : '(no files found)',
    };
  },
};
