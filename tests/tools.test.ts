import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ToolRegistry,
  createDefaultTools,
  createGlobTool,
  createGrepTool,
  editFileTool,
  globTool,
  grepTool,
  listFilesTool,
  readFileTool,
  resolveWorkspacePath,
  runCommandTool,
  truncateOutput,
  writeFileTool,
} from '../src/tools/index.js';
import { isCapabilityAllowed } from '../src/tools/registry.js';
import {
  createRunCommandTool,
  terminateChildProcess,
  type ExecFileFn,
} from '../src/tools/run-command.js';
import type { Tool, ToolContext } from '../src/types.js';

describe('resolveWorkspacePath', () => {
  it('resolves relative paths inside workspace root', () => {
    const root = path.resolve('workspace-root');
    const resolved = resolveWorkspacePath(root, 'src/index.ts');
    expect(resolved).toBe(path.join(root, 'src', 'index.ts'));
  });

  it('allows workspace root itself via "."', () => {
    const root = path.resolve('workspace-root');
    expect(resolveWorkspacePath(root, '.')).toBe(root);
  });

  it('blocks parent directory traversal', () => {
    const root = path.resolve('workspace-root');
    expect(() => resolveWorkspacePath(root, '../outside.txt')).toThrow(
      /escapes workspace root/i,
    );
  });

  it('blocks sibling directory prefix tricks', () => {
    const base = path.resolve('takt-workspace');
    const siblingFile = path.join(`${base}2`, 'secret.txt');
    expect(() => resolveWorkspacePath(base, siblingFile)).toThrow(
      /escapes workspace root/i,
    );
  });

  it('blocks absolute paths outside workspace root', () => {
    const root = path.resolve('workspace-root');
    const outside =
      process.platform === 'win32'
        ? 'C:\\Windows\\win.ini'
        : '/etc/passwd';
    expect(() => resolveWorkspacePath(root, outside)).toThrow(
      /escapes workspace root/i,
    );
  });

  it('blocks null bytes in path', () => {
    const root = path.resolve('workspace-root');
    expect(() => resolveWorkspacePath(root, 'bad\0path.txt')).toThrow();
  });

  it('handles Windows drive letter casing consistently', () => {
    if (process.platform !== 'win32') {
      return;
    }
    const upperRoot = 'C:\\src\\takt';
    const lowerTarget = 'c:\\src\\takt\\src\\types.ts';
    expect(resolveWorkspacePath(upperRoot, lowerTarget).toLowerCase()).toBe(
      'c:\\src\\takt\\src\\types.ts',
    );
  });
});

describe('truncateOutput', () => {
  it('returns text unchanged when within maxChars', () => {
    const result = truncateOutput('hello world', 50);
    expect(result).toEqual({ text: 'hello world', truncated: false });
  });

  it('keeps 60% head and 25% tail with omission marker when over maxChars', () => {
    const input = 'A'.repeat(120) + 'B'.repeat(80); // 200 chars
    const result = truncateOutput(input, 100);
    expect(result.truncated).toBe(true);
    expect(result.text.startsWith('A'.repeat(60))).toBe(true);
    expect(result.text.endsWith('B'.repeat(25))).toBe(true);
    expect(result.text).toContain(
      '\n... [truncated 115 chars to save tokens] ...\n',
    );
  });
});

describe('ToolRegistry', () => {
  it('returns registered definitions and looks up tools by name', () => {
    const registry = new ToolRegistry(createDefaultTools());
    const names = registry.getDefinitions().map((d) => d.name);
    expect(names).toEqual([
      'list_files',
      'read_file',
      'write_file',
      'edit_file',
      'run_command',
      'grep',
      'glob',
    ]);
    expect(registry.get('read_file')).toBe(readFileTool);
    expect(registry.get('edit_file')).toBe(editFileTool);
    expect(registry.get('grep')).toBe(grepTool);
    expect(registry.get('glob')).toBe(globTool);
    expect(typeof createGrepTool).toBe('function');
    expect(typeof createGlobTool).toBe('function');
    expect(registry.get('nonexistent')).toBeUndefined();
  });

  it('returns error result for unknown tool', async () => {
    const registry = new ToolRegistry([]);
    const res = await registry.execute('missing', {}, { workspaceRoot: '.' });
    expect(res.ok).toBe(false);
    expect(res.output).toContain('Unknown tool');
  });

  it('catches thrown tool errors and applies output truncation', async () => {
    const failingTool: Tool = {
      definition: {
        name: 'boom',
        description: 'Always throws',
        parameters: { type: 'object', properties: {} },
      },
      capability: 'read',
      requiresConfirmation: false,
      async execute() {
        throw new Error('X'.repeat(200));
      },
    };
    const registry = new ToolRegistry([failingTool], 100);
    const res = await registry.execute('boom', {}, { workspaceRoot: '.' });
    expect(res.ok).toBe(false);
    expect(res.truncated).toBe(true);
    expect(res.output).toContain('Error: ');
    expect(res.output).toContain('chars to save tokens');
  });

  it('preserves result.usage when returned by a tool alongside truncation', async () => {
    const usage = {
      promptTokens: 120,
      candidatesTokens: 45,
      totalTokens: 165,
    };
    const usageTool: Tool = {
      definition: {
        name: 'nested_llm_tool',
        description: 'Returns usage metadata',
        parameters: { type: 'object', properties: {} },
      },
      capability: 'network',
      requiresConfirmation: false,
      async execute(args, ctx) {
        expect(ctx.remainingTokenBudget).toBe(500);
        const longText = args.long === true ? 'A'.repeat(200) : 'short result';
        return { ok: true, output: longText, usage };
      },
    };
    const plainTool: Tool = {
      definition: {
        name: 'plain_tool',
        description: 'Returns no usage',
        parameters: { type: 'object', properties: {} },
      },
      capability: 'read',
      requiresConfirmation: false,
      async execute() {
        return { ok: true, output: 'plain' };
      },
    };

    const registry = new ToolRegistry([usageTool, plainTool], 100);
    const nonTruncated = await registry.execute(
      'nested_llm_tool',
      { long: false },
      { workspaceRoot: '.', remainingTokenBudget: 500 },
    );
    expect(nonTruncated).toEqual({
      ok: true,
      output: 'short result',
      truncated: false,
      usage,
    });

    const truncated = await registry.execute(
      'nested_llm_tool',
      { long: true },
      { workspaceRoot: '.', remainingTokenBudget: 500 },
    );
    expect(truncated.ok).toBe(true);
    expect(truncated.truncated).toBe(true);
    expect(truncated.usage).toEqual(usage);

    const plainRes = await registry.execute(
      'plain_tool',
      {},
      { workspaceRoot: '.' },
    );
    expect(plainRes).toEqual({
      ok: true,
      output: 'plain',
      truncated: false,
    });
    expect('usage' in plainRes).toBe(false);
  });

  it('annotates default tools with expected capabilities', () => {
    expect(writeFileTool.capability).toBe('write');
    expect(editFileTool.capability).toBe('write');
    expect(grepTool.capability).toBe('read');
    expect(globTool.capability).toBe('read');
    expect(runCommandTool.capability).toBe('exec');
  });

  it('evaluates isCapabilityAllowed across default, no-exec, and readonly modes', () => {
    expect(isCapabilityAllowed('read', 'default')).toBe(true);
    expect(isCapabilityAllowed('write', 'default')).toBe(true);
    expect(isCapabilityAllowed('exec', 'default')).toBe(true);
    expect(isCapabilityAllowed('network', 'default')).toBe(true);

    expect(isCapabilityAllowed('read', 'no-exec')).toBe(true);
    expect(isCapabilityAllowed('write', 'no-exec')).toBe(true);
    expect(isCapabilityAllowed('exec', 'no-exec')).toBe(false);
    expect(isCapabilityAllowed('network', 'no-exec')).toBe(true);

    expect(isCapabilityAllowed('read', 'readonly')).toBe(true);
    expect(isCapabilityAllowed('write', 'readonly')).toBe(false);
    expect(isCapabilityAllowed('exec', 'readonly')).toBe(false);
    expect(isCapabilityAllowed('network', 'readonly')).toBe(false);
  });

  it('filters getDefinitions() and enforces mode in execute() including setMode()', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-mode-'));
    try {
      const networkTool: Tool = {
        definition: {
          name: 'fetch_data',
          description: 'Mock network tool',
          parameters: { type: 'object', properties: {} },
        },
        capability: 'network',
        requiresConfirmation: false,
        async execute() {
          return { ok: true, output: 'network ok' };
        },
      };
      const unannotatedTool: Tool = {
        definition: {
          name: 'legacy_tool',
          description: 'Missing capability',
          parameters: { type: 'object', properties: {} },
        },
        requiresConfirmation: false,
        async execute() {
          return { ok: true, output: 'should never run' };
        },
      };

      const registry = new ToolRegistry(
        [...createDefaultTools(), networkTool, unannotatedTool],
        8000,
        'no-exec',
      );
      expect(registry.getMode()).toBe('no-exec');
      expect(registry.isAllowed(unannotatedTool)).toBe(false);
      expect(registry.getDefinitions().map((d) => d.name)).toEqual([
        'list_files',
        'read_file',
        'write_file',
        'edit_file',
        'grep',
        'glob',
        'fetch_data',
      ]);

      const blockedExec = await registry.execute(
        'run_command',
        { command: 'echo hi' },
        { workspaceRoot: tmpDir },
      );
      expect(blockedExec).toEqual({
        ok: false,
        output:
          'Error: Tool "run_command" (capability: exec) is disabled in "no-exec" mode.',
        truncated: false,
      });

      const blockedUnannotated = await registry.execute(
        'legacy_tool',
        {},
        { workspaceRoot: tmpDir },
      );
      expect(blockedUnannotated).toEqual({
        ok: false,
        output:
          'Error: Tool "legacy_tool" (capability: unspecified) is disabled in "no-exec" mode.',
        truncated: false,
      });

      const allowedNetworkInNoExec = await registry.execute(
        'fetch_data',
        {},
        { workspaceRoot: tmpDir },
      );
      expect(allowedNetworkInNoExec.ok).toBe(true);
      expect(allowedNetworkInNoExec.output).toBe('network ok');

      registry.setMode('readonly');
      expect(registry.getMode()).toBe('readonly');
      expect(registry.getDefinitions().map((d) => d.name)).toEqual([
        'list_files',
        'read_file',
        'grep',
        'glob',
      ]);

      const blockedWrite = await registry.execute(
        'write_file',
        { path: 'x.txt', content: 'hi' },
        { workspaceRoot: tmpDir },
      );
      expect(blockedWrite).toEqual({
        ok: false,
        output:
          'Error: Tool "write_file" (capability: write) is disabled in "readonly" mode.',
        truncated: false,
      });

      const blockedNetwork = await registry.execute(
        'fetch_data',
        {},
        { workspaceRoot: tmpDir },
      );
      expect(blockedNetwork).toEqual({
        ok: false,
        output:
          'Error: Tool "fetch_data" (capability: network) is disabled in "readonly" mode.',
        truncated: false,
      });

      const allowedRead = await registry.execute(
        'list_files',
        {},
        { workspaceRoot: tmpDir },
      );
      expect(allowedRead.ok).toBe(true);

      registry.setMode('default');
      expect(registry.getMode()).toBe('default');
      expect(registry.getDefinitions().map((d) => d.name)).toEqual([
        'list_files',
        'read_file',
        'write_file',
        'edit_file',
        'run_command',
        'grep',
        'glob',
        'fetch_data',
      ]);
      const allowedWriteAfterReset = await registry.execute(
        'write_file',
        { path: 'ok.txt', content: 'yes' },
        { workspaceRoot: tmpDir },
      );
      expect(allowedWriteAfterReset.ok).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('MVP workspace tools', () => {
  let tmpDir: string;
  let ctx: ToolContext;

  const tryCreateSymlink = async (
    target: string,
    linkPath: string,
    type: 'file' | 'dir' | 'junction',
  ): Promise<boolean> => {
    try {
      await fs.symlink(target, linkPath, type);
      return true;
    } catch (error: unknown) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (code !== 'EPERM') {
        throw error;
      }
      return false;
    }
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-tools-'));
    ctx = { workspaceRoot: tmpDir };
  });

  afterEach(async () => {
    await fs.rm(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  it('list_files ignores .git, node_modules, dist and respects maxDepth', async () => {
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'dist'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'src', 'deep'), { recursive: true });

    await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), 'ref', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, 'node_modules', 'pkg', 'index.js'),
      '',
      'utf8',
    );
    await fs.writeFile(path.join(tmpDir, 'dist', 'cli.js'), '', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'README.md'), '# Takt', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'a.ts'), 'export {};', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, 'src', 'deep', 'b.ts'),
      'export {};',
      'utf8',
    );

    expect(listFilesTool.requiresConfirmation).toBe(false);

    const depth1 = await listFilesTool.execute({ maxDepth: 1 }, ctx);
    expect(depth1.ok).toBe(true);
    expect(depth1.output).toBe('README.md\nsrc/');

    const depth3 = await listFilesTool.execute({}, ctx);
    expect(depth3.ok).toBe(true);
    expect(depth3.output).toBe('README.md\nsrc/a.ts\nsrc/deep/b.ts');
  });

  it('list_files filters via .gitignore and .taktignore while keeping .env.example/.env.sample', async () => {
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'build'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });

    await fs.writeFile(
      path.join(tmpDir, '.gitignore'),
      '*.log\nbuild/\n!.env\n!.git\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(tmpDir, '.taktignore'),
      '!keep.log\ntemp.txt\n',
      'utf8',
    );
    await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), 'ref', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'KEY=1', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.local'), 'KEY=2', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.example'), 'KEY=', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.sample'), 'KEY=', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'debug.log'), 'log', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'keep.log'), 'keep', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'temp.txt'), 'tmp', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'build', 'out.js'), 'js', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'index.ts'), 'export {};', 'utf8');

    const res = await listFilesTool.execute({}, ctx);
    expect(res.ok).toBe(true);
    expect(res.output.split('\n')).toEqual([
      '.env.example',
      '.env.sample',
      '.gitignore',
      '.taktignore',
      'keep.log',
      'src/index.ts',
    ]);
  });

  it('list_files supports !dist override and explicit non-security ignored start paths', async () => {
    await fs.mkdir(path.join(tmpDir, 'dist', 'sub'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });

    await fs.writeFile(path.join(tmpDir, '.gitignore'), '*.log\n!dist\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'dist', 'app.js'), 'js', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'dist', 'sub', 'helper.js'), 'js', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'dist', 'ignore.log'), 'log', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'dist', '.env'), 'SECRET=1', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'main.ts'), 'export {};', 'utf8');

    const negatedRes = await listFilesTool.execute({}, ctx);
    expect(negatedRes.ok).toBe(true);
    expect(negatedRes.output.split('\n')).toEqual([
      '.gitignore',
      'dist/app.js',
      'dist/sub/helper.js',
      'src/main.ts',
    ]);

    // Remove !dist negation; baseline dist ignore applies from root, but explicit path: 'dist' works.
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '*.log\n', 'utf8');

    const rootRes = await listFilesTool.execute({}, ctx);
    expect(rootRes.ok).toBe(true);
    expect(rootRes.output.split('\n')).toEqual(['.gitignore', 'src/main.ts']);

    const explicitDistRes = await listFilesTool.execute({ path: 'dist' }, ctx);
    expect(explicitDistRes.ok).toBe(true);
    expect(explicitDistRes.output.split('\n')).toEqual([
      'dist/app.js',
      'dist/sub/helper.js',
    ]);
  });

  it('list_files refuses direct and symlinked .env/.git start paths', async () => {
    await fs.mkdir(path.join(tmpDir, '.git', 'hooks'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, '.env.secrets'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), 'ref', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'SECRET=1', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.secrets', 'creds.txt'), 'secret', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'a.ts'), 'export {};', 'utf8');

    for (const blocked of ['.env', '.env.local', '.git', '.git/hooks', '.env.secrets', '../outside']) {
      const res = await listFilesTool.execute({ path: blocked }, ctx);
      expect(res.ok).toBe(false);
    }

    const missingRes = await listFilesTool.execute({ path: 'missing-dir' }, ctx);
    expect(missingRes.ok).toBe(false);

    const fileRes = await listFilesTool.execute({ path: 'src/a.ts' }, ctx);
    expect(fileRes.ok).toBe(false);

    const dirType = process.platform === 'win32' ? 'junction' : 'dir';
    if (
      await tryCreateSymlink(
        path.join(tmpDir, '.git'),
        path.join(tmpDir, 'git-link'),
        dirType,
      )
    ) {
      const gitLinkRes = await listFilesTool.execute({ path: 'git-link' }, ctx);
      expect(gitLinkRes.ok).toBe(false);
      expect(gitLinkRes.output).toMatch(/protected/i);
    }

    if (
      await tryCreateSymlink(
        path.join(tmpDir, '.env.secrets'),
        path.join(tmpDir, 'env-dir-link'),
        dirType,
      )
    ) {
      const envDirLinkRes = await listFilesTool.execute(
        { path: 'env-dir-link' },
        ctx,
      );
      expect(envDirLinkRes.ok).toBe(false);
      expect(envDirLinkRes.output).toMatch(/protected/i);
    }

    if (
      await tryCreateSymlink(
        path.join(tmpDir, '.env'),
        path.join(tmpDir, 'secret'),
        'file',
      )
    ) {
      const secretLinkRes = await listFilesTool.execute({ path: 'secret' }, ctx);
      expect(secretLinkRes.ok).toBe(false);
      expect(secretLinkRes.output).toMatch(/protected/i);
    }
  });

  it('list_files skips symlink dirs, broken symlinks, and unsafe file symlinks while allowing safe file symlinks', async () => {

    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-list-outside-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'src', 'nested'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, '.gitignore'), '*.log\n', 'utf8');
      await fs.writeFile(path.join(tmpDir, 'src', 'nested', 'ok.ts'), 'export {};', 'utf8');
      await fs.writeFile(path.join(tmpDir, '.env'), 'KEY=secret', 'utf8');
      await fs.writeFile(path.join(tmpDir, '.env.example'), 'KEY=example', 'utf8');
      await fs.writeFile(path.join(tmpDir, '.git', 'HEAD'), 'ref', 'utf8');
      await fs.writeFile(path.join(outsideDir, 'outside.txt'), 'secret', 'utf8');

      const dirType = process.platform === 'win32' ? 'junction' : 'dir';
      await tryCreateSymlink(
        path.join(tmpDir, 'src'),
        path.join(tmpDir, 'dir-link'),
        dirType,
      );
      const danglingTarget = path.join(tmpDir, 'dangling-target');
      await fs.mkdir(danglingTarget, { recursive: true });
      await tryCreateSymlink(
        danglingTarget,
        path.join(tmpDir, 'broken-link'),
        dirType,
      );
      await fs.rm(danglingTarget, { recursive: true, force: true });

      const safeFileCreated = await tryCreateSymlink(
        path.join(tmpDir, 'src', 'nested', 'ok.ts'),
        path.join(tmpDir, 'safe-link.ts'),
        'file',
      );
      const exampleLinkCreated = await tryCreateSymlink(
        path.join(tmpDir, '.env.example'),
        path.join(tmpDir, 'example-link'),
        'file',
      );
      await tryCreateSymlink(
        path.join(tmpDir, '.env'),
        path.join(tmpDir, 'env-link'),
        'file',
      );
      await tryCreateSymlink(
        path.join(tmpDir, '.git', 'HEAD'),
        path.join(tmpDir, 'git-file-link'),
        'file',
      );
      await tryCreateSymlink(
        path.join(outsideDir, 'outside.txt'),
        path.join(tmpDir, 'outside-link'),
        'file',
      );
      await tryCreateSymlink(
        path.join(tmpDir, 'src', 'nested', 'ok.ts'),
        path.join(tmpDir, 'ignored-link.log'),
        'file',
      );

      const res = await listFilesTool.execute({}, ctx);
      expect(res.ok).toBe(true);

      const expected = ['.env.example', '.gitignore', 'src/nested/ok.ts'];
      if (exampleLinkCreated) {
        expected.push('example-link');
      }
      if (safeFileCreated) {
        expected.push('safe-link.ts');
      }
      expected.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

      expect(res.output.split('\n')).toEqual(expected);
      expect(res.output).not.toContain('dir-link');
      expect(res.output).not.toContain('broken-link');
      expect(res.output).not.toContain('env-link');
      expect(res.output).not.toContain('git-file-link');
      expect(res.output).not.toContain('outside-link');
      expect(res.output).not.toContain('ignored-link.log');
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('read_file supports 1-indexed line slicing and blocks .env while allowing .env.example', async () => {
    expect(readFileTool.requiresConfirmation).toBe(false);

    await fs.writeFile(
      path.join(tmpDir, 'notes.txt'),
      'line1\nline2\nline3\nline4',
      'utf8',
    );
    await fs.writeFile(path.join(tmpDir, '.env'), 'GEMINI_API_KEY=secret', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, '.env.local'),
      'GEMINI_API_KEY=secret',
      'utf8',
    );
    await fs.writeFile(
      path.join(tmpDir, '.env.example'),
      'GEMINI_API_KEY=your_key',
      'utf8',
    );

    const slice = await readFileTool.execute(
      { path: 'notes.txt', startLine: 2, endLine: 3 },
      ctx,
    );
    expect(slice.ok).toBe(true);
    expect(slice.output).toBe('2: line2\n3: line3');

    const envRes = await readFileTool.execute({ path: '.env' }, ctx);
    expect(envRes.ok).toBe(false);
    expect(envRes.output).toMatch(/blocked/i);

    const envLocalRes = await readFileTool.execute({ path: '.env.local' }, ctx);
    expect(envLocalRes.ok).toBe(false);

    const exampleRes = await readFileTool.execute({ path: '.env.example' }, ctx);
    expect(exampleRes.ok).toBe(true);
    expect(exampleRes.output).toBe('1: GEMINI_API_KEY=your_key');
  });

  it('write_file creates nested directories and requires confirmation', async () => {
    expect(writeFileTool.requiresConfirmation).toBe(true);

    const res = await writeFileTool.execute(
      { path: 'nested/dir/hello.txt', content: 'hello takt' },
      ctx,
    );
    expect(res.ok).toBe(true);
    expect(res.output).toContain('nested/dir/hello.txt');

    const written = await fs.readFile(
      path.join(tmpDir, 'nested', 'dir', 'hello.txt'),
      'utf8',
    );
    expect(written).toBe('hello takt');

    const registry = new ToolRegistry([writeFileTool]);
    const escapeRes = await registry.execute(
      'write_file',
      { path: '../escape.txt', content: 'bad' },
      ctx,
    );
    expect(escapeRes.ok).toBe(false);
    expect(escapeRes.output).toMatch(/escapes workspace root/i);

    const envWriteRes = await writeFileTool.execute(
      { path: '.env', content: 'GEMINI_API_KEY=overwrite' },
      ctx,
    );
    expect(envWriteRes.ok).toBe(false);
    expect(envWriteRes.output).toMatch(/blocked/i);

    const envLocalWriteRes = await writeFileTool.execute(
      { path: '.env.local', content: 'GEMINI_API_KEY=overwrite' },
      ctx,
    );
    expect(envLocalWriteRes.ok).toBe(false);

    const exampleWriteRes = await writeFileTool.execute(
      { path: '.env.example', content: 'GEMINI_API_KEY=placeholder' },
      ctx,
    );
    expect(exampleWriteRes.ok).toBe(true);
  });

  it('blocks symlink escapes outside workspace and symlinks pointing to .env', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-outside-'));
    try {
      const outsideFile = path.join(outsideDir, 'secret.txt');
      await fs.writeFile(outsideFile, 'top-secret', 'utf8');
      await fs.writeFile(path.join(tmpDir, '.env'), 'GEMINI_API_KEY=secret', 'utf8');

      // Directory link (junction on Windows works without elevated privileges)
      const escapeDirLink = path.join(tmpDir, 'escape-dir');
      try {
        await fs.symlink(
          outsideDir,
          escapeDirLink,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        expect(() =>
          resolveWorkspacePath(tmpDir, 'escape-dir/secret.txt'),
        ).toThrow(/escapes workspace root/i);
        expect(() =>
          resolveWorkspacePath(tmpDir, 'escape-dir/new-nested/file.txt'),
        ).toThrow(/escapes workspace root/i);
      } catch (error: unknown) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (code !== 'EPERM') {
          throw error;
        }
      }

      // File symlink pointing to .env inside workspace
      const envLink = path.join(tmpDir, 'innocent.txt');
      try {
        await fs.symlink(path.join(tmpDir, '.env'), envLink, 'file');
        const readLinkRes = await readFileTool.execute(
          { path: 'innocent.txt' },
          ctx,
        );
        expect(readLinkRes.ok).toBe(false);
        expect(readLinkRes.output).toMatch(/blocked/i);

        const writeLinkRes = await writeFileTool.execute(
          { path: 'innocent.txt', content: 'overwrite' },
          ctx,
        );
        expect(writeLinkRes.ok).toBe(false);
        expect(writeLinkRes.output).toMatch(/blocked/i);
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

  it('run_command strips GEMINI_API_KEY from child environment', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'super-secret-env-key';
    try {
      const res = await runCommandTool.execute(
        {
          command:
            'node -e "console.log(process.env.GEMINI_API_KEY ?? \'MISSING\')"',
        },
        ctx,
      );
      expect(res.ok).toBe(true);
      expect(res.output).toContain('MISSING');
      expect(res.output).not.toContain('super-secret-env-key');
    } finally {
      if (prevKey === undefined) {
        delete process.env.GEMINI_API_KEY;
      } else {
        process.env.GEMINI_API_KEY = prevKey;
      }
    }
  });

  it('run_command executes commands, handles non-zero exit, and enforces timeout', async () => {
    expect(runCommandTool.requiresConfirmation).toBe(true);

    const okRes = await runCommandTool.execute(
      { command: 'node -e "console.log(\'hi\')"' },
      ctx,
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.output).toContain('exitCode: 0');
    expect(okRes.output).toContain('hi');

    const failRes = await runCommandTool.execute(
      { command: 'node -e "console.error(\'oops\'); process.exit(2)"' },
      ctx,
    );
    expect(failRes.ok).toBe(false);
    expect(failRes.output).toMatch(/exitCode: [1-9]\d*/);
    expect(failRes.output).toContain('oops');

    const exitCodeRes = await runCommandTool.execute(
      { command: 'exit 3' },
      ctx,
    );
    expect(exitCodeRes.ok).toBe(false);
    expect(exitCodeRes.output).toContain('exitCode: 3');

    const timeoutRes = await runCommandTool.execute(
      { command: 'node -e "setTimeout(() => {}, 5000)"', timeoutMs: 200 },
      ctx,
    );
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.output).toMatch(/timed out/i);
  });

  it('run_command short-circuits immediately without spawning when signal is already aborted', async () => {
    const spawnFn = vi.fn();
    const tool = createRunCommandTool({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
    });
    const controller = new AbortController();
    controller.abort();

    const res = await tool.execute(
      { command: 'node -e "console.log(1)"' },
      { workspaceRoot: tmpDir, signal: controller.signal },
    );

    expect(res).toEqual({
      ok: false,
      output: 'Error: Command aborted.',
    });
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('run_command aborts mid-execution, removes abort listener on completion and abort, and resolves via 500ms fallback if child hangs', async () => {
    const createMockChild = (pid: number | undefined) => {
      const emitter = new EventEmitter() as EventEmitter & {
        pid: number | undefined;
        kill: ReturnType<typeof vi.fn>;
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      emitter.pid = pid;
      emitter.kill = vi.fn();
      emitter.stdout = new EventEmitter();
      emitter.stderr = new EventEmitter();
      return emitter;
    };

    // 1. Normal completion cleans up abort listener
    {
      const child = createMockChild(4321);
      const spawnFn = vi.fn(() => child as unknown as ChildProcess);
      const terminateProcess = vi.fn();
      const tool = createRunCommandTool({
        spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
        terminateProcess,
      });

      const controller = new AbortController();
      const addSpy = vi.spyOn(controller.signal, 'addEventListener');
      const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

      const promise = tool.execute(
        { command: 'echo ok' },
        { workspaceRoot: tmpDir, signal: controller.signal },
      );

      child.stdout.emit('data', Buffer.from('done\n'));
      child.emit('close', 0, null);
      const res = await promise;

      expect(res.ok).toBe(true);
      expect(res.output).toContain('done');
      expect(terminateProcess).not.toHaveBeenCalled();
      expect(addSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy.mock.calls[0]?.[0]).toBe('abort');
      expect(removeSpy.mock.calls[0]?.[1]).toBe(addSpy.mock.calls[0]?.[1]);
    }

    // 2. Mid-execution abort terminates child and resolves within 500ms fallback if close is not emitted
    vi.useFakeTimers();
    try {
      const child = createMockChild(9876);
      const spawnFn = vi.fn(() => child as unknown as ChildProcess);
      const execFileFn = vi.fn<ExecFileFn>((_file, _args, _opts, cb) => {
        cb(null);
      });
      const tool = createRunCommandTool({
        spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
        execFileFn,
        platform: 'win32',
      });

      const controller = new AbortController();
      const addSpy = vi.spyOn(controller.signal, 'addEventListener');
      const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

      const promise = tool.execute(
        { command: 'Start-Sleep 30' },
        { workspaceRoot: tmpDir, signal: controller.signal },
      );

      child.stdout.emit('data', Buffer.from('partial'));
      controller.abort();

      expect(execFileFn).toHaveBeenCalledTimes(1);
      expect(execFileFn).toHaveBeenCalledWith(
        'taskkill',
        ['/pid', '9876', '/T', '/F'],
        { windowsHide: true },
        expect.any(Function),
      );

      await vi.advanceTimersByTimeAsync(500);
      const res = await promise;

      expect(res.ok).toBe(false);
      expect(res.output).toContain('Error: Command aborted.');
      expect(res.output).toContain('partial');
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy.mock.calls[0]?.[1]).toBe(addSpy.mock.calls[0]?.[1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('terminateChildProcess validates PID strictly on win32, uses execFile taskkill, falls back to child.kill(), and uses SIGTERM on non-win32', () => {
    // Valid PID on win32 -> taskkill without shell
    const killOk = vi.fn();
    const execOk = vi.fn<ExecFileFn>((_file, _args, _opts, cb) => cb(null));
    terminateChildProcess(
      { pid: 2468, kill: killOk },
      { platform: 'win32', execFileFn: execOk },
    );
    expect(execOk).toHaveBeenCalledWith(
      'taskkill',
      ['/pid', '2468', '/T', '/F'],
      { windowsHide: true },
      expect.any(Function),
    );
    expect(killOk).not.toHaveBeenCalled();

    // Valid PID on win32 when taskkill errors -> fallback to child.kill()
    const killOnErr = vi.fn();
    const execErr = vi.fn<ExecFileFn>((_file, _args, _opts, cb) =>
      cb(new Error('taskkill failed')),
    );
    terminateChildProcess(
      { pid: 2468, kill: killOnErr },
      { platform: 'win32', execFileFn: execErr },
    );
    expect(execErr).toHaveBeenCalledTimes(1);
    expect(killOnErr).toHaveBeenCalledTimes(1);

    // Invalid PIDs on win32 -> never invoke taskkill, fallback to child.kill()
    for (const invalidPid of [
      undefined,
      0,
      -42,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      const killInvalid = vi.fn();
      const execInvalid = vi.fn<ExecFileFn>();
      terminateChildProcess(
        { pid: invalidPid, kill: killInvalid },
        { platform: 'win32', execFileFn: execInvalid },
      );
      expect(execInvalid).not.toHaveBeenCalled();
      expect(killInvalid).toHaveBeenCalledTimes(1);
    }

    // Non-Windows -> SIGTERM without taskkill
    const killPosix = vi.fn();
    const execPosix = vi.fn<ExecFileFn>();
    terminateChildProcess(
      { pid: 2468, kill: killPosix },
      { platform: 'linux', execFileFn: execPosix },
    );
    expect(execPosix).not.toHaveBeenCalled();
    expect(killPosix).toHaveBeenCalledWith('SIGTERM');
  });
});
