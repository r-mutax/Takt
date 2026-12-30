import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const BLOCKED_ENV_KEYS = new Set(['GEMINI_API_KEY', 'GOOGLE_API_KEY']);

function createSanitizedEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!BLOCKED_ENV_KEYS.has(key.toUpperCase())) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function formatCommandOutput(
  exitCode: number,
  stdout: string,
  stderr: string,
  timedOutAfterMs?: number,
): string {
  const parts: string[] = [];
  if (timedOutAfterMs !== undefined) {
    parts.push(`Error: Command timed out after ${timedOutAfterMs}ms`);
  }
  parts.push(`exitCode: ${exitCode}`);
  if (stdout.length > 0) {
    parts.push(`stdout:\n${stdout.trimEnd()}`);
  }
  if (stderr.length > 0) {
    parts.push(`stderr:\n${stderr.trimEnd()}`);
  }
  return parts.join('\n');
}

/** Executes a shell command in the workspace root with timeout enforcement. */
export const runCommandTool: Tool = {
  definition: {
    name: 'run_command',
    description:
      'Execute a shell command in the workspace root and return exitCode, stdout, and stderr.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Shell command to execute.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Timeout in milliseconds (default 30000, max 120000).',
        },
      },
      required: ['command'],
    },
  },
  capability: 'exec',
  requiresConfirmation: true,

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    if (typeof args.command !== 'string' || args.command.trim().length === 0) {
      return {
        ok: false,
        output: 'Error: "command" must be a non-empty string.',
      };
    }

    let timeoutMs = DEFAULT_TIMEOUT_MS;
    if (args.timeoutMs !== undefined) {
      if (
        typeof args.timeoutMs !== 'number' ||
        !Number.isFinite(args.timeoutMs) ||
        args.timeoutMs <= 0
      ) {
        return {
          ok: false,
          output: 'Error: "timeoutMs" must be a positive integer.',
        };
      }
      timeoutMs = Math.min(Math.floor(args.timeoutMs), MAX_TIMEOUT_MS);
    }

    const command = args.command;
    const isWin32 = process.platform === 'win32';
    const shell = isWin32 ? 'powershell.exe' : 'sh';
    const shellArgs = isWin32
      ? ['-NoProfile', '-Command', command]
      : ['-c', command];
    const cwd = path.resolve(ctx.workspaceRoot);

    return new Promise<ToolResult>((resolve) => {
      const child = spawn(shell, shellArgs, {
        cwd,
        env: createSanitizedEnv(process.env),
        windowsHide: true,
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;
      let timedOut = false;

      const finish = (result: ToolResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
        const fallback = setTimeout(() => {
          const stdout = Buffer.concat(stdoutChunks).toString('utf8');
          const stderr = Buffer.concat(stderrChunks).toString('utf8');
          finish({
            ok: false,
            output: formatCommandOutput(1, stdout, stderr, timeoutMs),
          });
        }, 500);
        fallback.unref();
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });

      child.on('error', (err: Error) => {
        finish({
          ok: false,
          output: `Error: ${err.message}`,
        });
      });

      child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        const exitCode = code ?? (signal ? 1 : 0);

        if (timedOut) {
          finish({
            ok: false,
            output: formatCommandOutput(exitCode, stdout, stderr, timeoutMs),
          });
          return;
        }

        finish({
          ok: exitCode === 0,
          output: formatCommandOutput(exitCode, stdout, stderr),
        });
      });
    });
  },
};
