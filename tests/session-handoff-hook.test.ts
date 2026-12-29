import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const HOOK_SCRIPT = path.resolve(import.meta.dirname, '..', '.agents', 'scripts', 'load-handoff.mjs');
const tempDirs: string[] = [];

interface HookResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface SessionStartOutput {
  injectSteps?: Array<{
    systemMessage?: {
      systemMessage?: string;
    };
  }>;
}

async function makeTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-handoff-test-'));
  tempDirs.push(dir);
  return dir;
}

function runLoadHandoff(
  stdinPayload: string,
  envOverrides: Record<string, string | undefined> = {}
): Promise<HookResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK_SCRIPT], {
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });

    child.stdin.write(stdinPayload);
    child.stdin.end();
  });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('session-handoff SessionStart hook (load-handoff.mjs)', () => {
  it('returns {} when neither today nor yesterday handoff exists', async () => {
    const workspace = await makeTempWorkspace();
    const res = await runLoadHandoff(
      JSON.stringify({ workspacePaths: [workspace] }),
      { TAKT_HANDOFF_DATE: '2026-12-30' }
    );

    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({});
  });

  it('falls back to yesterday handoff when today does not exist', async () => {
    const workspace = await makeTempWorkspace();
    const logsDir = path.join(workspace, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(
      path.join(logsDir, '2026-12-29.md'),
      '# Session Handoff — 2026-12-29\n\n## Done\n- Finished issue 006\n',
      'utf8'
    );

    const res = await runLoadHandoff(
      JSON.stringify({ workspacePaths: [workspace] }),
      { TAKT_HANDOFF_DATE: '2026-12-30' }
    );

    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout) as SessionStartOutput;
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage;
    expect(message).toBeDefined();
    expect(message).toContain('Loaded session handoff from logs/2026-12-29.md:');
    expect(message).toContain('Finished issue 006');
  });

  it('prefers today handoff when both today and yesterday exist', async () => {
    const workspace = await makeTempWorkspace();
    const logsDir = path.join(workspace, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(logsDir, '2026-12-29.md'), 'Yesterday entry', 'utf8');
    await fs.writeFile(path.join(logsDir, '2026-12-30.md'), 'Today entry', 'utf8');

    const res = await runLoadHandoff(
      JSON.stringify({ workspacePaths: [workspace] }),
      { TAKT_HANDOFF_DATE: '2026-12-30' }
    );

    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout) as SessionStartOutput;
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage;
    expect(message).toContain('Loaded session handoff from logs/2026-12-30.md:');
    expect(message).toContain('Today entry');
    expect(message).not.toContain('Yesterday entry');
  });

  it('falls back to yesterday when today handoff is empty', async () => {
    const workspace = await makeTempWorkspace();
    const logsDir = path.join(workspace, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(logsDir, '2026-12-29.md'), 'Yesterday fallback', 'utf8');
    await fs.writeFile(path.join(logsDir, '2026-12-30.md'), '   \n\n  ', 'utf8');

    const res = await runLoadHandoff(
      JSON.stringify({ cwd: workspace }),
      { TAKT_HANDOFF_DATE: '2026-12-30' }
    );

    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout) as SessionStartOutput;
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage;
    expect(message).toContain('Loaded session handoff from logs/2026-12-29.md:');
    expect(message).toContain('Yesterday fallback');
  });

  it('truncates oversized handoff files at 4000 chars while preserving the tail', async () => {
    const workspace = await makeTempWorkspace();
    const logsDir = path.join(workspace, 'logs');
    await fs.mkdir(logsDir, { recursive: true });

    const earliestMarker = 'EARLIEST_SESSION_MARKER_001';
    const recentMarker = 'RECENT_SESSION_MARKER_999';
    const paddingLines = Array.from({ length: 120 }, (_, i) => `Line ${i}: ${'x'.repeat(40)}`).join('\n');
    const oversizedContent = `${earliestMarker}\n${paddingLines}\n\n## Session 18:45\n- ${recentMarker}\n`;
    expect(oversizedContent.length).toBeGreaterThan(4000);

    await fs.writeFile(path.join(logsDir, '2026-12-30.md'), oversizedContent, 'utf8');

    const res = await runLoadHandoff(
      JSON.stringify({ workspacePaths: [workspace] }),
      { TAKT_HANDOFF_DATE: '2026-12-30' }
    );

    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout) as SessionStartOutput;
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    const prefix = 'Loaded session handoff from logs/2026-12-30.md:\n\n';
    expect(message.startsWith(prefix)).toBe(true);

    const injectedBody = message.slice(prefix.length);
    expect(injectedBody.length).toBeLessThanOrEqual(4000);
    expect(injectedBody).toContain('truncated earlier entries');
    expect(injectedBody).toContain(recentMarker);
    expect(injectedBody).not.toContain(earliestMarker);
  });

  it('handles year boundary local calendar rollover cleanly', async () => {
    const workspace = await makeTempWorkspace();
    const logsDir = path.join(workspace, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(logsDir, '2026-12-31.md'), 'New Year Eve handoff', 'utf8');

    const res = await runLoadHandoff(
      JSON.stringify({ workspacePaths: [workspace] }),
      { TAKT_HANDOFF_DATE: '2027-01-01' }
    );

    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout) as SessionStartOutput;
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage;
    expect(message).toContain('Loaded session handoff from logs/2026-12-31.md:');
    expect(message).toContain('New Year Eve handoff');
  });

  it('fails open with {} on invalid stdin JSON', async () => {
    const res = await runLoadHandoff('{not valid json', {
      TAKT_HANDOFF_DATE: '2026-12-30',
    });

    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({});
  });
});
