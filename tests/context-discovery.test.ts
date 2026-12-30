import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_CONTEXT_FILE_BYTES,
  discoverAgentContext,
  parseSkillFrontmatter,
  resolveHomeDir,
} from '../src/context/discovery.js';

describe('resolveHomeDir', () => {
  it('returns undefined when explicitHomeDir is empty string for hermetic tests', () => {
    expect(
      resolveHomeDir({ HOME: '/some/home', USERPROFILE: 'C:\\Users\\x' }, ''),
    ).toBeUndefined();
    expect(resolveHomeDir({ HOME: '/some/home' }, '   ')).toBeUndefined();
  });

  it('resolves explicitHomeDir when non-empty', () => {
    const resolved = resolveHomeDir({}, './custom-home');
    expect(resolved).toBe(path.resolve('./custom-home'));
  });

  it('prefers HOME over USERPROFILE and falls back to USERPROFILE when HOME is empty', () => {
    expect(
      resolveHomeDir({ HOME: '  /tmp/home-a  ', USERPROFILE: '/tmp/home-b' }),
    ).toBe(path.resolve('/tmp/home-a'));

    expect(
      resolveHomeDir({ HOME: '   ', USERPROFILE: '/tmp/home-b' }),
    ).toBe(path.resolve('/tmp/home-b'));
  });
});

describe('parseSkillFrontmatter', () => {
  it('parses single-line quoted fields and YAML block scalars (>- and |)', () => {
    const folded = [
      '---',
      'name: "code-reviewer"',
      'description: >-',
      '  Use this skill when reviewing completed Issue implementations',
      '  or git diffs in Takt.',
      '---',
      '# Code Reviewer',
    ].join('\n');

    expect(parseSkillFrontmatter(folded, 'fallback')).toEqual({
      name: 'code-reviewer',
      description:
        'Use this skill when reviewing completed Issue implementations or git diffs in Takt.',
    });

    const literal = [
      '---',
      "name: 'literal-skill'",
      'description: |-',
      '  First line.',
      '  Second line.',
      '---',
    ].join('\r\n');

    expect(parseSkillFrontmatter(literal, 'fallback')).toEqual({
      name: 'literal-skill',
      description: 'First line. Second line.',
    });
  });

  it('falls back to fallbackName and first non-empty non-heading line', () => {
    const noFrontmatter = [
      '# Heading Title',
      '',
      '  First meaningful body line with   extra spaces.',
      'Second line.',
    ].join('\n');

    expect(parseSkillFrontmatter(noFrontmatter, 'my-skill')).toEqual({
      name: 'my-skill',
      description: 'First meaningful body line with extra spaces.',
    });
  });

  it('truncates description to <= 120 chars and rejects invalid skill names', () => {
    const longDesc = `---\nname: valid_skill.1\ndescription: ${'a'.repeat(150)}\n---\n`;
    const parsed = parseSkillFrontmatter(longDesc, 'fallback');
    expect(parsed).not.toBeNull();
    expect(parsed?.description.length).toBeLessThanOrEqual(120);
    expect(parsed?.description.endsWith('...')).toBe(true);

    expect(
      parseSkillFrontmatter('---\nname: ../evil\ndescription: ok\n---\n', 'fb'),
    ).toBeNull();
    expect(
      parseSkillFrontmatter('---\nname: a/b\ndescription: ok\n---\n', 'fb'),
    ).toBeNull();
    expect(
      parseSkillFrontmatter('---\nname: ..\ndescription: ok\n---\n', 'fb'),
    ).toBeNull();
    expect(
      parseSkillFrontmatter('---\ndescription: ok\n---\n', '../bad-dir'),
    ).toBeNull();
  });

  it('parses all Takt repository .agents/skills/*/SKILL.md files cleanly', async () => {
    const skillsDir = path.resolve('.agents/skills');
    const entries = await fs.readdir(skillsDir, { withFileTypes: true });
    expect(entries.length).toBeGreaterThan(0);

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const content = await fs.readFile(
        path.join(skillsDir, entry.name, 'SKILL.md'),
        'utf8',
      );
      const parsed = parseSkillFrontmatter(content, entry.name);
      expect(parsed).not.toBeNull();
      expect(parsed?.name).toBe(entry.name);
      expect(parsed?.description.length).toBeGreaterThan(0);
      expect(parsed?.description.length).toBeLessThanOrEqual(120);
    }
  });
});

describe('discoverAgentContext', () => {
  let tmpDir: string;
  let workspaceDir: string;
  let homeDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-ctx-'));
    workspaceDir = path.join(tmpDir, 'workspace');
    homeDir = path.join(tmpDir, 'home');
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(homeDir, { recursive: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('isolates global context when explicitHomeDir is empty string', async () => {
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'global-s'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(homeDir, '.agents', 'AGENTS.md'),
      'Global instructions',
      'utf8',
    );
    await fs.writeFile(
      path.join(homeDir, '.agents', 'skills', 'global-s', 'SKILL.md'),
      '---\nname: global-s\ndescription: Global skill\n---\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(workspaceDir, 'AGENTS.md'),
      'Workspace instructions',
      'utf8',
    );

    const ctx = discoverAgentContext({
      workspaceRoot: workspaceDir,
      env: { HOME: homeDir },
      explicitHomeDir: '',
    });

    expect(ctx.homeDir).toBeUndefined();
    expect(ctx.globalAgentsMd).toBeUndefined();
    expect(ctx.workspaceAgentsMd).toBe('Workspace instructions');
    expect(ctx.skills.size).toBe(0);
  });

  it('gives workspace skills precedence on exact name collision and scans 1 level deep', async () => {
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'shared'), {
      recursive: true,
    });
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'global-only'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(homeDir, '.agents', 'skills', 'shared', 'SKILL.md'),
      '---\nname: shared\ndescription: Global version\n---\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(homeDir, '.agents', 'skills', 'global-only', 'SKILL.md'),
      '---\nname: global-only\ndescription: Only global\n---\n',
      'utf8',
    );

    await fs.mkdir(
      path.join(workspaceDir, '.agents', 'skills', 'ws-renamed', 'nested'),
      { recursive: true },
    );
    await fs.writeFile(
      path.join(workspaceDir, '.agents', 'skills', 'ws-renamed', 'SKILL.md'),
      '---\nname: shared\ndescription: Workspace version\n---\n',
      'utf8',
    );
    // Nested level-2 SKILL.md should not be discovered
    await fs.writeFile(
      path.join(
        workspaceDir,
        '.agents',
        'skills',
        'ws-renamed',
        'nested',
        'SKILL.md',
      ),
      '---\nname: nested-ignored\ndescription: Should be ignored\n---\n',
      'utf8',
    );

    const ctx = discoverAgentContext({
      workspaceRoot: workspaceDir,
      explicitHomeDir: homeDir,
    });

    expect([...ctx.skills.keys()]).toEqual(['global-only', 'shared']);
    expect(ctx.skills.get('shared')).toMatchObject({
      name: 'shared',
      description: 'Workspace version',
      source: 'workspace',
      scopeRoot: path.resolve(workspaceDir),
    });
    expect(ctx.skills.get('global-only')).toMatchObject({
      name: 'global-only',
      description: 'Only global',
      source: 'global',
      scopeRoot: path.resolve(homeDir),
    });
  });

  it('deduplicates global and workspace AGENTS.md when pointing to the same real file', async () => {
    const nestedWorkspace = path.join(homeDir, 'repo');
    await fs.mkdir(nestedWorkspace, { recursive: true });
    await fs.mkdir(path.join(homeDir, '.agents'), { recursive: true });
    const wsAgents = path.join(nestedWorkspace, 'AGENTS.md');
    const globalAgents = path.join(homeDir, '.agents', 'AGENTS.md');
    await fs.writeFile(wsAgents, 'Shared AGENTS content', 'utf8');
    await fs.writeFile(globalAgents, 'Shared AGENTS content', 'utf8');

    const origRealpath = fsSync.realpathSync.bind(fsSync);
    const resolvedGlobal = path.resolve(globalAgents);
    const realWs = origRealpath(wsAgents);
    vi.spyOn(fsSync, 'realpathSync').mockImplementation(((
      p: fsSync.PathLike,
    ) => {
      if (path.resolve(String(p)) === resolvedGlobal) {
        return realWs;
      }
      return origRealpath(p);
    }) as typeof fsSync.realpathSync);

    const ctx = discoverAgentContext({
      workspaceRoot: nestedWorkspace,
      explicitHomeDir: homeDir,
    });

    expect(ctx.workspaceAgentsMd).toBe('Shared AGENTS content');
    expect(ctx.globalAgentsMd).toBeUndefined();
  });

  it('skips files larger than 64 KiB and non-file entries', async () => {
    await fs.writeFile(
      path.join(workspaceDir, 'AGENTS.md'),
      'A'.repeat(MAX_CONTEXT_FILE_BYTES + 1),
      'utf8',
    );
    await fs.mkdir(path.join(workspaceDir, '.agents', 'skills', 'dir-skill', 'SKILL.md'), {
      recursive: true,
    });
    await fs.mkdir(path.join(workspaceDir, '.agents', 'skills', 'big-skill'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspaceDir, '.agents', 'skills', 'big-skill', 'SKILL.md'),
      `---\nname: big-skill\ndescription: too big\n---\n${'B'.repeat(MAX_CONTEXT_FILE_BYTES)}`,
      'utf8',
    );

    const ctx = discoverAgentContext({
      workspaceRoot: workspaceDir,
      explicitHomeDir: '',
    });

    expect(ctx.workspaceAgentsMd).toBeUndefined();
    expect(ctx.skills.size).toBe(0);
  });

  it('blocks symlink escapes outside scope root and symlinks targeting .env', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-ctx-out-'));
    try {
      await fs.mkdir(path.join(outsideDir, 'evil-skill'), { recursive: true });
      await fs.writeFile(
        path.join(outsideDir, 'evil-skill', 'SKILL.md'),
        '---\nname: evil-skill\ndescription: Outside\n---\n',
        'utf8',
      );
      await fs.mkdir(path.join(workspaceDir, '.agents', 'skills'), {
        recursive: true,
      });
      await fs.mkdir(path.join(homeDir, '.agents', 'skills'), {
        recursive: true,
      });

      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      try {
        await fs.symlink(
          path.join(outsideDir, 'evil-skill'),
          path.join(workspaceDir, '.agents', 'skills', 'evil-ws'),
          linkType,
        );
        await fs.symlink(
          path.join(outsideDir, 'evil-skill'),
          path.join(homeDir, '.agents', 'skills', 'evil-global'),
          linkType,
        );

        // Allowed dotfiles symlink inside homeDir
        const dotfilesSkill = path.join(homeDir, 'dotfiles', 'good-skill');
        await fs.mkdir(dotfilesSkill, { recursive: true });
        await fs.writeFile(
          path.join(dotfilesSkill, 'SKILL.md'),
          '---\nname: good-skill\ndescription: In homeDir dotfiles\n---\n',
          'utf8',
        );
        await fs.symlink(
          dotfilesSkill,
          path.join(homeDir, '.agents', 'skills', 'good-skill'),
          linkType,
        );

        const ctx = discoverAgentContext({
          workspaceRoot: workspaceDir,
          explicitHomeDir: homeDir,
        });
        expect([...ctx.skills.keys()]).toEqual(['good-skill']);
      } catch (error: unknown) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (code !== 'EPERM') {
          throw error;
        }
      }

      // Symlink pointing to .env inside workspace must be rejected
      await fs.writeFile(
        path.join(workspaceDir, '.env'),
        'GEMINI_API_KEY=secret',
        'utf8',
      );
      await fs.mkdir(path.join(workspaceDir, '.agents', 'skills', 'env-skill'), {
        recursive: true,
      });
      try {
        await fs.symlink(
          path.join(workspaceDir, '.env'),
          path.join(workspaceDir, 'AGENTS.md'),
          'file',
        );
        await fs.symlink(
          path.join(workspaceDir, '.env'),
          path.join(
            workspaceDir,
            '.agents',
            'skills',
            'env-skill',
            'SKILL.md',
          ),
          'file',
        );
        const envCtx = discoverAgentContext({
          workspaceRoot: workspaceDir,
          explicitHomeDir: '',
        });
        expect(envCtx.workspaceAgentsMd).toBeUndefined();
        expect(envCtx.skills.has('env-skill')).toBe(false);
      } catch (error: unknown) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (code !== 'EPERM') {
          throw error;
        }
      }
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('enforces realpath escape and .env rejection deterministically via realpathSync', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-ctx-mock-'));
    try {
      const wsSkillDir = path.join(workspaceDir, '.agents', 'skills', 'escape-ws');
      const wsEnvSkillDir = path.join(workspaceDir, '.agents', 'skills', 'env-ws');
      const homeSkillDir = path.join(homeDir, '.agents', 'skills', 'escape-home');
      const homeDotfilesDir = path.join(homeDir, 'dotfiles', 'ok-skill');
      await fs.mkdir(wsSkillDir, { recursive: true });
      await fs.mkdir(wsEnvSkillDir, { recursive: true });
      await fs.mkdir(homeSkillDir, { recursive: true });
      await fs.mkdir(homeDotfilesDir, { recursive: true });

      const wsSkillFile = path.join(wsSkillDir, 'SKILL.md');
      const wsEnvSkillFile = path.join(wsEnvSkillDir, 'SKILL.md');
      const homeSkillFile = path.join(homeSkillDir, 'SKILL.md');
      const homeDotfilesFile = path.join(homeDotfilesDir, 'SKILL.md');
      const homeOkLinkFile = path.join(homeDir, '.agents', 'skills', 'ok-skill', 'SKILL.md');
      await fs.mkdir(path.dirname(homeOkLinkFile), { recursive: true });

      await fs.writeFile(wsSkillFile, '---\nname: escape-ws\ndescription: x\n---\n', 'utf8');
      await fs.writeFile(wsEnvSkillFile, '---\nname: env-ws\ndescription: x\n---\n', 'utf8');
      await fs.writeFile(homeSkillFile, '---\nname: escape-home\ndescription: x\n---\n', 'utf8');
      await fs.writeFile(homeOkLinkFile, '---\nname: ok-skill\ndescription: In homeDir\n---\n', 'utf8');
      await fs.writeFile(homeDotfilesFile, '---\nname: ok-skill\ndescription: In homeDir\n---\n', 'utf8');

      const origRealpath = fsSync.realpathSync.bind(fsSync);
      const realWsSkill = path.resolve(wsSkillFile);
      const realWsEnvSkill = path.resolve(wsEnvSkillFile);
      const realHomeSkill = path.resolve(homeSkillFile);
      const realHomeOkLink = path.resolve(homeOkLinkFile);
      const realDotfilesTarget = origRealpath(homeDotfilesFile);
      const envTarget = path.join(origRealpath(workspaceDir), '.env');

      vi.spyOn(fsSync, 'realpathSync').mockImplementation(((
        p: fsSync.PathLike,
      ) => {
        const resolved = path.resolve(String(p));
        if (resolved === realWsSkill || resolved === realHomeSkill) {
          return path.join(outsideDir, 'SKILL.md');
        }
        if (resolved === realWsEnvSkill) {
          return envTarget;
        }
        if (resolved === realHomeOkLink) {
          return realDotfilesTarget;
        }
        return origRealpath(p);
      }) as typeof fsSync.realpathSync);

      const ctx = discoverAgentContext({
        workspaceRoot: workspaceDir,
        explicitHomeDir: homeDir,
      });

      expect([...ctx.skills.keys()]).toEqual(['ok-skill']);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});
