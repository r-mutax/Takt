import fs from 'node:fs/promises';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import { isProtectedEnvFile, resolveWorkspacePath } from './workspace-path.js';

/** Reads a UTF-8 file inside the workspace with optional 1-indexed line slicing. */
export const readFileTool: Tool = {
  definition: {
    name: 'read_file',
    description:
      'Read a UTF-8 file inside the workspace, with optional 1-indexed inclusive startLine and endLine.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the file relative to workspace root.',
        },
        startLine: {
          type: 'integer',
          description: 'Optional 1-indexed inclusive start line.',
        },
        endLine: {
          type: 'integer',
          description: 'Optional 1-indexed inclusive end line.',
        },
      },
      required: ['path'],
    },
  },
  capability: 'read',
  requiresConfirmation: false,

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    if (typeof args.path !== 'string' || args.path.trim().length === 0) {
      return { ok: false, output: 'Error: "path" must be a non-empty string.' };
    }

    const filePath = resolveWorkspacePath(ctx.workspaceRoot, args.path);

    if (isProtectedEnvFile(filePath)) {
      return {
        ok: false,
        output: 'Error: Reading .env files is blocked for security reasons.',
      };
    }

    let startLine = 1;
    if (args.startLine !== undefined) {
      if (
        typeof args.startLine !== 'number' ||
        !Number.isFinite(args.startLine) ||
        args.startLine < 1
      ) {
        return {
          ok: false,
          output: 'Error: "startLine" must be a positive integer (>= 1).',
        };
      }
      startLine = Math.floor(args.startLine);
    }

    let requestedEndLine: number | undefined;
    if (args.endLine !== undefined) {
      if (
        typeof args.endLine !== 'number' ||
        !Number.isFinite(args.endLine) ||
        args.endLine < 1
      ) {
        return {
          ok: false,
          output: 'Error: "endLine" must be a positive integer (>= 1).',
        };
      }
      requestedEndLine = Math.floor(args.endLine);
    }

    if (requestedEndLine !== undefined && startLine > requestedEndLine) {
      return {
        ok: false,
        output: 'Error: "startLine" must be less than or equal to "endLine".',
      };
    }

    const stats = await fs.stat(filePath);
    if (stats.isDirectory()) {
      return {
        ok: false,
        output: `Error: "${args.path}" is a directory, not a file.`,
      };
    }

    const content = await fs.readFile(filePath, 'utf8');
    if (content.length === 0) {
      return { ok: true, output: '' };
    }

    const lines = content.split(/\r?\n/);
    const endLine =
      requestedEndLine !== undefined
        ? Math.min(lines.length, requestedEndLine)
        : lines.length;

    if (startLine > lines.length) {
      return { ok: true, output: '' };
    }

    const numbered = lines
      .slice(startLine - 1, endLine)
      .map((line, index) => `${startLine + index}: ${line}`)
      .join('\n');

    return { ok: true, output: numbered };
  },
};
