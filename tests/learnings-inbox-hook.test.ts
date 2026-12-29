import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = path.resolve(process.cwd(), '.agents', 'scripts', 'check-learnings-inbox.mjs');
const HOOKS_PATH = path.resolve(process.cwd(), '.agents', 'hooks.json');
const REPO_INBOX_PATH = path.resolve(process.cwd(), 'docs', 'learnings-inbox.md');

interface HookResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function runHook(stdinPayload: string): Promise<HookResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [SCRIPT_PATH], (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') {
        reject(error);
        return;
      }
      resolve({
        stdout,
        stderr,
        exitCode: error && typeof error.code === 'number' ? error.code : 0,
      });
    });

    if (!child.stdin) {
      reject(new Error('Child stdin is unavailable'));
      return;
    }
    child.stdin.write(stdinPayload);
    child.stdin.end();
  });
}

async function createTempWorkspace(inboxContent?: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-learnings-inbox-'));
  if (inboxContent !== undefined) {
    const docsDir = path.join(dir, 'docs');
    await fs.mkdir(docsDir, { recursive: true });
    await fs.writeFile(path.join(docsDir, 'learnings-inbox.md'), inboxContent, 'utf8');
  }
  return dir;
}

describe('check-learnings-inbox SessionStart hook', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  it('outputs {} when docs/learnings-inbox.md is missing', async () => {
    const workspace = await createTempWorkspace();
    tempDirs.push(workspace);

    const result = await runHook(JSON.stringify({ workspacePaths: [workspace] }));

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });

  it('outputs {} when active inbox count is 5 (threshold is strictly > 5)', async () => {
    const workspace = await createTempWorkspace(
      [
        '# Learnings Inbox',
        '',
        '## Inbox',
        '- [ ] 2026-12-29 [tools] Lesson 1',
        '- [ ] 2026-12-29 [tools] Lesson 2',
        '- [ ] 2026-12-29 [core] Lesson 3',
        '- [ ] 2026-12-29 [llm] Lesson 4',
        '- [ ] 2026-12-29 [tests] Lesson 5',
        '',
        '## Promoted / Archived',
        '',
      ].join('\n')
    );
    tempDirs.push(workspace);

    const result = await runHook(JSON.stringify({ workspacePaths: [workspace] }));

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });

  it('outputs SessionStart injectSteps notice when active inbox count is 6', async () => {
    const workspace = await createTempWorkspace(
      [
        '# Learnings Inbox',
        '',
        '## Inbox',
        '- [ ] 2026-12-29 [tools] Lesson 1',
        '- [ ] 2026-12-29 [tools] Lesson 2',
        '- [ ] 2026-12-29 [core] Lesson 3',
        '- [ ] 2026-12-29 [llm] Lesson 4',
        '- [ ] 2026-12-29 [tests] Lesson 5',
        '- [ ] 2026-12-29 [cli] Lesson 6',
        '',
        '## Promoted / Archived',
        '',
      ].join('\n')
    );
    tempDirs.push(workspace);

    const result = await runHook(JSON.stringify({ workspacePaths: [workspace] }));

    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage;
    expect(message).toBeDefined();
    expect(message).toContain('6');
    expect(message).toContain('docs/learnings-inbox.md');
  });

  it('ignores checked - [x] items, HTML comments, and items under Promoted / Archived', async () => {
    const workspace = await createTempWorkspace(
      [
        '# Learnings Inbox',
        '',
        '## Inbox',
        '<!-- - [ ] 2026-01-01 [example] Commented example 1 -->',
        '<!--',
        '- [ ] 2026-01-01 [example] Commented example 2',
        '-->',
        '- [x] 2026-12-28 [tools] Already promoted',
        '- [ ] 2026-12-29 [tools] Active 1',
        '- [ ] 2026-12-29 [tools] Active 2',
        '- [ ] 2026-12-29 [tools] Active 3',
        '- [ ] 2026-12-29 [tools] Active 4',
        '- [ ] 2026-12-29 [tools] Active 5',
        '',
        '## Promoted / Archived',
        '- [ ] 2026-12-20 [old] Unchecked item in archive should not count',
        '- [x] 2026-12-21 [old] Checked item in archive',
        '',
      ].join('\n')
    );
    tempDirs.push(workspace);

    const result = await runHook(JSON.stringify({ cwd: workspace }));

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });

  it('fails open with {} on malformed stdin JSON', async () => {
    const result = await runHook('{not-valid-json');

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });

  it('ships repo docs/learnings-inbox.md with 0 active items and valid .agents/hooks.json', async () => {
    const inboxContent = await fs.readFile(REPO_INBOX_PATH, 'utf8');
    const repoResult = await runHook(JSON.stringify({ workspacePaths: [process.cwd()] }));
    expect(repoResult.exitCode).toBe(0);
    expect(JSON.parse(repoResult.stdout)).toEqual({});
    expect(inboxContent).toContain('## Inbox');
    expect(inboxContent).toContain('## Promoted / Archived');

    const hooksRaw = await fs.readFile(HOOKS_PATH, 'utf8');
    const hooks = JSON.parse(hooksRaw) as Record<string, unknown>;
    expect(hooks['secret-guard']).toBeDefined();
    expect(hooks['learnings-inbox-reminder']).toEqual({
      enabled: true,
      SessionStart: [
        {
          type: 'command',
          command: 'node ./scripts/check-learnings-inbox.mjs',
          timeout: 5,
        },
      ],
    });
  });
});
