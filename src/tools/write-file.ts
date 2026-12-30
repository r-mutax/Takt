import fs from 'node:fs/promises';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import { isProtectedEnvFile, resolveWorkspacePath } from './workspace-path.js';

/** Writes or overwrites a UTF-8 file inside the workspace, creating parent directories. */
export const writeFileTool: Tool = {
  definition: {
    name: 'write_file',
    description:
      'Write UTF-8 content to a file inside the workspace, creating parent directories if needed.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the file relative to workspace root.',
        },
        content: {
          type: 'string',
          description: 'Full UTF-8 file content to write.',
        },
      },
      required: ['path', 'content'],
    },
  },
  capability: 'write',
  requiresConfirmation: true,

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    if (typeof args.path !== 'string' || args.path.trim().length === 0) {
      return { ok: false, output: 'Error: "path" must be a non-empty string.' };
    }
    if (typeof args.content !== 'string') {
      return { ok: false, output: 'Error: "content" must be a string.' };
    }

    const resolvedRoot = path.resolve(ctx.workspaceRoot);
    const filePath = resolveWorkspacePath(resolvedRoot, args.path);

    if (isProtectedEnvFile(filePath)) {
      return {
        ok: false,
        output: 'Error: Writing .env files is blocked for security reasons.',
      };
    }

    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, args.content, 'utf8');

    const relPath =
      path.relative(resolvedRoot, filePath).split(path.sep).join('/') || '.';
    const byteCount = Buffer.byteLength(args.content, 'utf8');

    return {
      ok: true,
      output: `Wrote ${byteCount} bytes to ${relPath}`,
    };
  },
};
