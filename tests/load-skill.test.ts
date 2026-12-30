import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type DiscoveredSkill,
  MAX_CONTEXT_FILE_BYTES,
} from '../src/context/discovery.js';
import {
  createDefaultTools,
  createLoadSkillTool,
} from '../src/tools/index.js';

function createSymlinkOrSkip(target: string, linkPath: string): boolean {
  try {
    fsSync.symlinkSync(target, linkPath);
    return true;
  } catch (error: unknown) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
      return false;
    }
    throw error;
  }
}

describe('createLoadSkillTool', () => {
  let tempRoot: string;
  let workspaceRoot: string;
  let homeDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-load-skill-'));
    workspaceRoot = path.join(tempRoot, 'workspace');
    homeDir = path.join(tempRoot, 'home');
    outsideDir = path.join(tempRoot, 'outside');
    await fs.mkdir(path.join(workspaceRoot, '.agents', 'skills', 'ws-skill'), {
      recursive: true,
    });
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'global-skill'), {
      recursive: true,
    });
    await fs.mkdir(outsideDir, { recursive: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('declares read capability without confirmation and is excluded from createDefaultTools()', () => {
    const tool = createLoadSkillTool(new Map());
    expect(tool.definition.name).toBe('load_skill');
    expect(tool.definition.parameters.required).toEqual(['name']);
    expect(tool.capability).toBe('read');
    expect(tool.requiresConfirmation).toBe(false);

    const defaultToolNames = createDefaultTools().map((t) => t.definition.name);
    expect(defaultToolNames).not.toContain('load_skill');
  });

  it('loads valid workspace and global skills wrapped in <skill> tags', async () => {
    const wsPath = path.join(
      workspaceRoot,
      '.agents',
      'skills',
      'ws-skill',
      'SKILL.md',
    );
    const globalPath = path.join(
      homeDir,
      '.agents',
      'skills',
      'global-skill',
      'SKILL.md',
    );
    await fs.writeFile(wsPath, '# Workspace Skill\nDo X </skill> carefully.');
    await fs.writeFile(globalPath, '# Global Skill\nDo Y.');

    const skills = new Map<string, DiscoveredSkill>([
      [
        'ws-skill',
        {
          name: 'ws-skill',
          description: 'Workspace skill',
          filePath: wsPath,
          scopeRoot: workspaceRoot,
          source: 'workspace',
        },
      ],
      [
        'global-skill',
        {
          name: 'global-skill',
          description: 'Global skill',
          filePath: globalPath,
          scopeRoot: homeDir,
          source: 'global',
        },
      ],
    ]);

    const tool = createLoadSkillTool(skills);
    const wsResult = await tool.execute(
      { name: 'ws-skill' },
      { workspaceRoot },
    );
    expect(wsResult.ok).toBe(true);
    expect(wsResult.output).toContain('<skill name="ws-skill">');
    expect(wsResult.output).toContain('# Workspace Skill');
    expect(wsResult.output).toContain('Do X <\\/skill> carefully.');
    expect(wsResult.output.endsWith('</skill>')).toBe(true);

    const globalResult = await tool.execute(
      { name: 'global-skill' },
      { workspaceRoot },
    );
    expect(globalResult.ok).toBe(true);
    expect(globalResult.output).toContain('<skill name="global-skill">');
    expect(globalResult.output).toContain('# Global Skill');
  });

  it('rejects unknown, empty, non-string, and invalid skill names', async () => {
    const tool = createLoadSkillTool(new Map());

    expect((await tool.execute({}, { workspaceRoot })).ok).toBe(false);
    expect((await tool.execute({ name: '' }, { workspaceRoot })).ok).toBe(false);
    expect((await tool.execute({ name: 123 }, { workspaceRoot })).ok).toBe(
      false,
    );
    expect(
      (await tool.execute({ name: '../evil' }, { workspaceRoot })).ok,
    ).toBe(false);
    expect((await tool.execute({ name: 'a/b' }, { workspaceRoot })).ok).toBe(
      false,
    );
    expect(
      (await tool.execute({ name: 'missing' }, { workspaceRoot })).ok,
    ).toBe(false);
  });

  it('checks stat.size <= 64 KiB before reading file contents', async () => {
    const bigPath = path.join(
      workspaceRoot,
      '.agents',
      'skills',
      'ws-skill',
      'SKILL.md',
    );
    await fs.writeFile(bigPath, 'a'.repeat(MAX_CONTEXT_FILE_BYTES + 1));

    const skills = new Map<string, DiscoveredSkill>([
      [
        'big-skill',
        {
          name: 'big-skill',
          description: 'Too big',
          filePath: bigPath,
          scopeRoot: workspaceRoot,
          source: 'workspace',
        },
      ],
    ]);

    const readSpy = vi.spyOn(fsSync, 'readFileSync');
    const tool = createLoadSkillTool(skills);
    const result = await tool.execute({ name: 'big-skill' }, { workspaceRoot });

    expect(result.ok).toBe(false);
    expect(result.output).toContain('exceeds maximum size');
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('enforces containment, regular-file check, and .env protection', async () => {
    const outsideFile = path.join(outsideDir, 'outside.md');
    await fs.writeFile(outsideFile, 'outside content');

    const envFile = path.join(workspaceRoot, '.env');
    await fs.writeFile(envFile, 'GEMINI_API_KEY=secret');

    const symlinkTarget = path.join(
      workspaceRoot,
      '.agents',
      'skills',
      'ws-skill',
      'escape.md',
    );
    const hasEscapeLink = createSymlinkOrSkip(outsideFile, symlinkTarget);

    const envLink = path.join(
      workspaceRoot,
      '.agents',
      'skills',
      'ws-skill',
      'env-link.md',
    );
    const hasEnvLink = createSymlinkOrSkip(envFile, envLink);

    const skills = new Map<string, DiscoveredSkill>([
      [
        'escaped-path',
        {
          name: 'escaped-path',
          description: 'Outside scope',
          filePath: outsideFile,
          scopeRoot: workspaceRoot,
          source: 'workspace',
        },
      ],
      [
        'env-direct',
        {
          name: 'env-direct',
          description: 'Env file',
          filePath: envFile,
          scopeRoot: workspaceRoot,
          source: 'workspace',
        },
      ],
      [
        'dir-skill',
        {
          name: 'dir-skill',
          description: 'Directory instead of file',
          filePath: path.join(workspaceRoot, '.agents', 'skills', 'ws-skill'),
          scopeRoot: workspaceRoot,
          source: 'workspace',
        },
      ],
    ]);

    if (hasEscapeLink) {
      skills.set('escaped-symlink', {
        name: 'escaped-symlink',
        description: 'Symlink escape',
        filePath: symlinkTarget,
        scopeRoot: workspaceRoot,
        source: 'workspace',
      });
    }
    if (hasEnvLink) {
      skills.set('env-symlink', {
        name: 'env-symlink',
        description: 'Symlink to env',
        filePath: envLink,
        scopeRoot: workspaceRoot,
        source: 'workspace',
      });
    }

    const tool = createLoadSkillTool(skills);

    expect(
      (await tool.execute({ name: 'escaped-path' }, { workspaceRoot })).ok,
    ).toBe(false);
    expect(
      (await tool.execute({ name: 'env-direct' }, { workspaceRoot })).ok,
    ).toBe(false);
    expect(
      (await tool.execute({ name: 'dir-skill' }, { workspaceRoot })).ok,
    ).toBe(false);

    if (hasEscapeLink) {
      expect(
        (await tool.execute({ name: 'escaped-symlink' }, { workspaceRoot })).ok,
      ).toBe(false);
    }
    if (hasEnvLink) {
      expect(
        (await tool.execute({ name: 'env-symlink' }, { workspaceRoot })).ok,
      ).toBe(false);
    }
  });
});
