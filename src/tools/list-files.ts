import fs from 'node:fs/promises';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import { resolveWorkspacePath } from './workspace-path.js';

const DEFAULT_MAX_DEPTH = 3;
const IGNORED_NAMES = new Set(['.git', 'node_modules', 'dist']);

function toPosixRelative(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

async function collectEntries(
  rootDir: string,
  currentDir: string,
  currentDepth: number,
  maxDepth: number,
  results: string[],
): Promise<void> {
  if (currentDepth > maxDepth) {
    return;
  }

  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_NAMES.has(entry.name)) {
      continue;
    }

    const fullPath = path.join(currentDir, entry.name);
    const relPath = toPosixRelative(rootDir, fullPath);

    if (entry.isDirectory()) {
      if (currentDepth < maxDepth) {
        await collectEntries(
          rootDir,
          fullPath,
          currentDepth + 1,
          maxDepth,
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

/** Lists files relative to the workspace root while skipping noisy directories. */
export const listFilesTool: Tool = {
  definition: {
    name: 'list_files',
    description:
      'List files inside the workspace relative to workspace root, ignoring .git, node_modules, and dist.',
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
    const startDir = resolveWorkspacePath(resolvedRoot, targetPath);

    const stats = await fs.stat(startDir);
    if (!stats.isDirectory()) {
      return {
        ok: false,
        output: `Error: "${targetPath}" is not a directory.`,
      };
    }

    const results: string[] = [];
    await collectEntries(resolvedRoot, startDir, 1, maxDepth, results);
    results.sort();

    return {
      ok: true,
      output: results.length > 0 ? results.join('\n') : '(no files found)',
    };
  },
};
