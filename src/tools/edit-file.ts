import fs from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import { isProtectedEnvFile, resolveWorkspacePath } from './workspace-path.js';

/** Maximum file size (1 MiB) accepted by `edit_file`. */
export const MAX_EDIT_FILE_BYTES = 1024 * 1024;

const BINARY_PROBE_BYTES = 8192;

type EolStyle = 'none' | 'crlf' | 'lf' | 'mixed';

function detectEol(text: string): EolStyle {
  const hasCrlf = text.includes('\r\n');
  const withoutCrlf = hasCrlf ? text.split('\r\n').join('') : text;
  const hasBareCr = withoutCrlf.includes('\r');
  const hasBareLf = withoutCrlf.includes('\n');

  if (!hasCrlf && !hasBareCr && !hasBareLf) {
    return 'none';
  }
  if (hasBareCr || (hasCrlf && hasBareLf)) {
    return 'mixed';
  }
  return hasCrlf ? 'crlf' : 'lf';
}

function normalizeEol(text: string, eol: EolStyle): string {
  if (eol === 'crlf') {
    return text.replace(/\r\n|\r|\n/g, '\r\n');
  }
  if (eol === 'lf') {
    return text.replace(/\r\n|\r|\n/g, '\n');
  }
  return text;
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r\n|\r|\n/).length;
}

/** Performs an exact search-and-replace edit on an existing UTF-8 workspace file. */
export const editFileTool: Tool = {
  definition: {
    name: 'edit_file',
    description:
      'Replace exact text in an existing UTF-8 file inside the workspace. Requires a unique match unless replaceAll is true.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the existing file relative to workspace root.',
        },
        target: {
          type: 'string',
          description: 'Exact non-empty text to search for and replace.',
        },
        replacement: {
          type: 'string',
          description: 'Replacement text (empty string allowed to delete target).',
        },
        replaceAll: {
          type: 'boolean',
          description:
            'Optional: replace all non-overlapping occurrences instead of requiring a single unique match (default: false).',
        },
      },
      required: ['path', 'target', 'replacement'],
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
    if (typeof args.target !== 'string' || args.target.length === 0) {
      return {
        ok: false,
        output: 'Error: "target" must be a non-empty string.',
      };
    }
    if (typeof args.replacement !== 'string') {
      return { ok: false, output: 'Error: "replacement" must be a string.' };
    }
    if (args.replaceAll !== undefined && typeof args.replaceAll !== 'boolean') {
      return { ok: false, output: 'Error: "replaceAll" must be a boolean.' };
    }

    const replaceAll = args.replaceAll ?? false;
    const resolvedRoot = path.resolve(ctx.workspaceRoot);

    let filePath: string;
    try {
      filePath = resolveWorkspacePath(resolvedRoot, args.path);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        output: message.startsWith('Error:') ? message : `Error: ${message}`,
      };
    }

    if (isProtectedEnvFile(filePath)) {
      return {
        ok: false,
        output: 'Error: Editing .env files is blocked for security reasons.',
      };
    }

    let stats: Stats;
    try {
      stats = await fs.stat(filePath);
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'ENOENT') {
        return {
          ok: false,
          output: `Error: File not found: "${args.path}".`,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        output: `Error: Failed to stat "${args.path}": ${message}`,
      };
    }

    if (!stats.isFile()) {
      return {
        ok: false,
        output: `Error: "${args.path}" is not a regular file.`,
      };
    }

    if (stats.size > MAX_EDIT_FILE_BYTES) {
      return {
        ok: false,
        output: `Error: File "${args.path}" (${stats.size} bytes) exceeds the ${MAX_EDIT_FILE_BYTES} byte limit.`,
      };
    }

    const buf = await fs.readFile(filePath);
    if (buf.length > MAX_EDIT_FILE_BYTES) {
      return {
        ok: false,
        output: `Error: File "${args.path}" (${buf.length} bytes) exceeds the ${MAX_EDIT_FILE_BYTES} byte limit.`,
      };
    }

    if (buf.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
      return {
        ok: false,
        output: `Error: "${args.path}" appears to be a binary file.`,
      };
    }

    let rawContent: string;
    try {
      rawContent = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(buf);
    } catch {
      return {
        ok: false,
        output: `Error: File "${args.path}" is not valid UTF-8.`,
      };
    }

    const hasBom = rawContent.startsWith('\uFEFF') && !args.target.startsWith('\uFEFF');
    const content = hasBom ? rawContent.slice(1) : rawContent;

    const eol = detectEol(content);
    const effectiveTarget = normalizeEol(args.target, eol);
    const effectiveReplacement = normalizeEol(args.replacement, eol);

    if (effectiveTarget === effectiveReplacement) {
      return {
        ok: false,
        output:
          'Error: Replacement text is identical to target text (no-op edit).',
      };
    }

    let count = 0;
    let firstIdx = -1;
    let searchFrom = 0;
    while (true) {
      const idx = content.indexOf(effectiveTarget, searchFrom);
      if (idx === -1) {
        break;
      }
      if (firstIdx === -1) {
        firstIdx = idx;
      }
      count += 1;
      searchFrom = idx + effectiveTarget.length;
    }

    if (count === 0) {
      return {
        ok: false,
        output: `Error: Target text not found in "${args.path}".`,
      };
    }

    if (count > 1 && !replaceAll) {
      return {
        ok: false,
        output: `Error: Target text matched ${count} occurrences in "${args.path}". Provide more context or set "replaceAll": true.`,
      };
    }

    const updatedContent = replaceAll
      ? content.split(effectiveTarget).join(effectiveReplacement)
      : content.slice(0, firstIdx) +
        effectiveReplacement +
        content.slice(firstIdx + effectiveTarget.length);

    const finalContent = hasBom ? `\uFEFF${updatedContent}` : updatedContent;
    await fs.writeFile(filePath, finalContent, 'utf8');

    const relPath =
      path.relative(resolvedRoot, filePath).split(path.sep).join('/') || '.';
    const removedLines = countLines(effectiveTarget) * count;
    const addedLines = countLines(effectiveReplacement) * count;

    return {
      ok: true,
      output: `Edited ${relPath} (${count} replacement(s), -${removedLines}/+${addedLines} lines)`,
    };
  },
};
