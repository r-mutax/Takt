import { execFile, spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { Tool, ToolContext, ToolResult } from '../types.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_ABORT_GRACE_MS = 500;
const BLOCKED_ENV_KEYS = new Set(['GEMINI_API_KEY', 'GOOGLE_API_KEY']);

/** Minimal execFile signature used for Windows process-tree termination. */
export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { windowsHide: boolean },
  callback: (error: Error | null) => void,
) => void;

/** Options for terminateChildProcess. */
export interface TerminateProcessTreeOptions {
  platform?: NodeJS.Platform;
  execFileFn?: ExecFileFn;
}

/** Optional dependency overrides for createRunCommandTool (used for testing). */
export interface RunCommandToolDeps {
  spawnFn?: typeof spawn;
  execFileFn?: ExecFileFn;
  platform?: NodeJS.Platform;
  terminateProcess?: (child: Pick<ChildProcess, 'pid' | 'kill'>) => void;
  abortGraceMs?: number;
}

const defaultExecFile: ExecFileFn = (file, args, options, callback) => {
  execFile(file, args, options, (error) => {
    callback(error);
  });
};

function safeChildKill(
  child: Pick<ChildProcess, 'kill'>,
  killSignal?: NodeJS.Signals,
): void {
  try {
    if (killSignal !== undefined) {
      child.kill(killSignal);
    } else {
      child.kill();
    }
  } catch {
    // Ignore errors if the child process has already exited.
  }
}

/**
 * Terminates a spawned child process (and its process tree on Windows via
 * `execFile('taskkill', ...)` after strict PID validation, never via a shell).
 */
export function terminateChildProcess(
  child: Pick<ChildProcess, 'pid' | 'kill'>,
  options: TerminateProcessTreeOptions = {},
): void {
  const platform = options.platform ?? process.platform;
  const execFileFn = options.execFileFn ?? defaultExecFile;

  if (platform === 'win32') {
    const pid = child.pid;
    if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
      try {
        execFileFn(
          'taskkill',
          ['/pid', String(pid), '/T', '/F'],
          { windowsHide: true },
          (error) => {
            if (error) {
              safeChildKill(child);
            }
          },
        );
      } catch {
        safeChildKill(child);
      }
      return;
    }

    safeChildKill(child);
    return;
  }

  safeChildKill(child, 'SIGTERM');
}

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
  aborted?: boolean,
): string {
  const parts: string[] = [];
  if (aborted) {
    parts.push('Error: Command aborted.');
  } else if (timedOutAfterMs !== undefined) {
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

/** Creates a run_command tool with optional DI overrides for process spawning and termination. */
export function createRunCommandTool(deps: RunCommandToolDeps = {}): Tool {
  const spawnFn = deps.spawnFn ?? spawn;
  const abortGraceMs = deps.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
  const terminateProcess =
    deps.terminateProcess ??
    ((child: Pick<ChildProcess, 'pid' | 'kill'>) =>
      terminateChildProcess(child, {
        platform: deps.platform,
        execFileFn: deps.execFileFn,
      }));

  return {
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
      if (ctx.signal?.aborted) {
        return {
          ok: false,
          output: 'Error: Command aborted.',
        };
      }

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
      const isWin32 = (deps.platform ?? process.platform) === 'win32';
      const shell = isWin32 ? 'powershell.exe' : 'sh';
      const shellArgs = isWin32
        ? ['-NoProfile', '-Command', command]
        : ['-c', command];
      const cwd = path.resolve(ctx.workspaceRoot);
      const signal = ctx.signal;

      return new Promise<ToolResult>((resolve) => {
        const child = spawnFn(shell, shellArgs, {
          cwd,
          env: createSanitizedEnv(process.env),
          windowsHide: true,
        });

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let settled = false;
        let timedOut = false;
        let aborted = false;
        let abortFallbackTimer: ReturnType<typeof setTimeout> | undefined;
        let timeoutFallbackTimer: ReturnType<typeof setTimeout> | undefined;

        const finish = (result: ToolResult): void => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          if (abortFallbackTimer !== undefined) {
            clearTimeout(abortFallbackTimer);
            abortFallbackTimer = undefined;
          }
          if (timeoutFallbackTimer !== undefined) {
            clearTimeout(timeoutFallbackTimer);
            timeoutFallbackTimer = undefined;
          }
          signal?.removeEventListener('abort', onAbort);
          resolve(result);
        };

        const onAbort = (): void => {
          if (settled || aborted) {
            return;
          }
          aborted = true;
          clearTimeout(timer);
          terminateProcess(child);
          abortFallbackTimer = setTimeout(() => {
            const stdout = Buffer.concat(stdoutChunks).toString('utf8');
            const stderr = Buffer.concat(stderrChunks).toString('utf8');
            finish({
              ok: false,
              output: formatCommandOutput(1, stdout, stderr, undefined, true),
            });
          }, abortGraceMs);
          abortFallbackTimer.unref();
        };

        const timer = setTimeout(() => {
          timedOut = true;
          safeChildKill(child);
          timeoutFallbackTimer = setTimeout(() => {
            const stdout = Buffer.concat(stdoutChunks).toString('utf8');
            const stderr = Buffer.concat(stderrChunks).toString('utf8');
            finish({
              ok: false,
              output: formatCommandOutput(1, stdout, stderr, timeoutMs),
            });
          }, abortGraceMs);
          timeoutFallbackTimer.unref();
        }, timeoutMs);

        signal?.addEventListener('abort', onAbort);
        if (signal?.aborted) {
          onAbort();
        }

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

        child.on(
          'close',
          (code: number | null, closeSignal: NodeJS.Signals | null) => {
            const stdout = Buffer.concat(stdoutChunks).toString('utf8');
            const stderr = Buffer.concat(stderrChunks).toString('utf8');
            const exitCode = code ?? (closeSignal ? 1 : 0);

            if (aborted) {
              finish({
                ok: false,
                output: formatCommandOutput(
                  exitCode,
                  stdout,
                  stderr,
                  undefined,
                  true,
                ),
              });
              return;
            }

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
          },
        );
      });
    },
  };
}

/** Executes a shell command in the workspace root with timeout enforcement. */
export const runCommandTool: Tool = createRunCommandTool();
