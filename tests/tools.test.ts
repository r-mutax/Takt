import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
});
