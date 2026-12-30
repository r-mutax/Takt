import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_EDIT_FILE_BYTES, editFileTool } from '../src/tools/edit-file.js';
import type { ToolContext } from '../src/types.js';

describe('editFileTool', () => {
  let tmpDir: string;
  let ctx: ToolContext;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-edit-file-'));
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

  it('declares write capability and requires confirmation', () => {
    expect(editFileTool.definition.name).toBe('edit_file');
    expect(editFileTool.capability).toBe('write');
    expect(editFileTool.requiresConfirmation).toBe(true);
    expect(MAX_EDIT_FILE_BYTES).toBe(1024 * 1024);
  });

  it('validates parameter types strictly', async () => {
    const file = path.join(tmpDir, 'sample.txt');
    await fs.writeFile(file, 'hello world\n', 'utf8');

    const badPath = await editFileTool.execute(
      { path: '   ', target: 'hello', replacement: 'hi' },
      ctx,
    );
    expect(badPath.ok).toBe(false);

    const emptyTarget = await editFileTool.execute(
      { path: 'sample.txt', target: '', replacement: 'hi' },
      ctx,
    );
    expect(emptyTarget.ok).toBe(false);

    const badReplacement = await editFileTool.execute(
      { path: 'sample.txt', target: 'hello', replacement: 123 },
      ctx,
    );
    expect(badReplacement.ok).toBe(false);

    const badReplaceAll = await editFileTool.execute(
      {
        path: 'sample.txt',
        target: 'hello',
        replacement: 'hi',
        replaceAll: 'true',
      },
      ctx,
    );
    expect(badReplaceAll.ok).toBe(false);
  });

  it('performs a single replacement, allows empty replacement, and reports line counts', async () => {
    const file = path.join(tmpDir, 'src', 'app.ts');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');

    const res = await editFileTool.execute(
      {
        path: 'src/app.ts',
        target: 'const b = 2;',
        replacement: 'const b = 20;\nconst b2 = 21;',
      },
      ctx,
    );
    expect(res.ok).toBe(true);
    expect(res.output).toBe('Edited src/app.ts (1 replacement(s), -1/+2 lines)');
    expect(await fs.readFile(file, 'utf8')).toBe(
      'const a = 1;\nconst b = 20;\nconst b2 = 21;\nconst c = 3;\n',
    );

    const delRes = await editFileTool.execute(
      {
        path: 'src/app.ts',
        target: 'const b2 = 21;\n',
        replacement: '',
      },
      ctx,
    );
    expect(delRes.ok).toBe(true);
    expect(delRes.output).toBe('Edited src/app.ts (1 replacement(s), -2/+0 lines)');
    expect(await fs.readFile(file, 'utf8')).toBe(
      'const a = 1;\nconst b = 20;\nconst c = 3;\n',
    );
  });

  it('preserves pure CRLF, pure LF, mixed EOL, and 0-newline files', async () => {
    // Pure CRLF: LF target/replacement normalized to CRLF
    const crlfFile = path.join(tmpDir, 'crlf.txt');
    await fs.writeFile(crlfFile, 'one\r\ntwo\r\nthree\r\n', 'utf8');
    const crlfRes = await editFileTool.execute(
      { path: 'crlf.txt', target: 'one\ntwo', replacement: 'ONE\nTWO\nEXTRA' },
      ctx,
    );
    expect(crlfRes.ok).toBe(true);
    expect(crlfRes.output).toBe('Edited crlf.txt (1 replacement(s), -2/+3 lines)');
    expect(await fs.readFile(crlfFile, 'utf8')).toBe(
      'ONE\r\nTWO\r\nEXTRA\r\nthree\r\n',
    );

    // Pure LF: CRLF target/replacement normalized to LF
    const lfFile = path.join(tmpDir, 'lf.txt');
    await fs.writeFile(lfFile, 'one\ntwo\nthree\n', 'utf8');
    const lfRes = await editFileTool.execute(
      { path: 'lf.txt', target: 'one\r\ntwo', replacement: 'ONE\r\nTWO' },
      ctx,
    );
    expect(lfRes.ok).toBe(true);
    expect(await fs.readFile(lfFile, 'utf8')).toBe('ONE\nTWO\nthree\n');

    // Mixed EOL: matched verbatim without normalizing
    const mixedFile = path.join(tmpDir, 'mixed.txt');
    await fs.writeFile(mixedFile, 'a\r\nb\nc\r\n', 'utf8');
    const mixedMiss = await editFileTool.execute(
      { path: 'mixed.txt', target: 'a\nb', replacement: 'x\ny' },
      ctx,
    );
    expect(mixedMiss.ok).toBe(false);
    const mixedHit = await editFileTool.execute(
      { path: 'mixed.txt', target: 'a\r\nb\nc', replacement: 'A\r\nB\nC' },
      ctx,
    );
    expect(mixedHit.ok).toBe(true);
    expect(await fs.readFile(mixedFile, 'utf8')).toBe('A\r\nB\nC\r\n');

    // 0-newline: matched verbatim
    const singleLine = path.join(tmpDir, 'single.txt');
    await fs.writeFile(singleLine, 'alpha beta', 'utf8');
    const singleRes = await editFileTool.execute(
      { path: 'single.txt', target: 'beta', replacement: 'gamma' },
      ctx,
    );
    expect(singleRes.ok).toBe(true);
    expect(await fs.readFile(singleLine, 'utf8')).toBe('alpha gamma');

    // Bare \r: matched verbatim without normalizing
    const bareCr = path.join(tmpDir, 'cr.txt');
    await fs.writeFile(bareCr, 'one\rtwo\r', 'utf8');
    const bareCrMiss = await editFileTool.execute(
      { path: 'cr.txt', target: 'one\ntwo', replacement: 'ONE\nTWO' },
      ctx,
    );
    expect(bareCrMiss.ok).toBe(false);
    const bareCrHit = await editFileTool.execute(
      { path: 'cr.txt', target: 'one\rtwo', replacement: 'ONE\rTWO' },
      ctx,
    );
    expect(bareCrHit.ok).toBe(true);
    expect(await fs.readFile(bareCr, 'utf8')).toBe('ONE\rTWO\r');
  });

  it('preserves leading UTF-8 BOM when absent from target', async () => {
    const bomFile = path.join(tmpDir, 'script.ps1');
    const contentBuf = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('Write-Host "old"\r\nWrite-Host "end"\r\n', 'utf8'),
    ]);
    await fs.writeFile(bomFile, contentBuf);

    const res = await editFileTool.execute(
      { path: 'script.ps1', target: '"old"', replacement: '"new"' },
      ctx,
    );
    expect(res.ok).toBe(true);

    const rawAfter = await fs.readFile(bomFile);
    expect(rawAfter.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(rawAfter.subarray(3).toString('utf8')).toBe(
      'Write-Host "new"\r\nWrite-Host "end"\r\n',
    );

    // When target explicitly includes BOM, match and allow modifying/removing it
    const stripBomRes = await editFileTool.execute(
      {
        path: 'script.ps1',
        target: '\uFEFFWrite-Host "new"',
        replacement: 'Write-Host "plain"',
      },
      ctx,
    );
    expect(stripBomRes.ok).toBe(true);
    const afterStrip = await fs.readFile(bomFile);
    expect(afterStrip.subarray(0, 3)).not.toEqual(
      Buffer.from([0xef, 0xbb, 0xbf]),
    );
    expect(afterStrip.toString('utf8')).toBe(
      'Write-Host "plain"\r\nWrite-Host "end"\r\n',
    );
  });

  it('keeps $& / $1 / $$ literal in both single and replaceAll modes', async () => {
    const file = path.join(tmpDir, 'dollars.txt');
    await fs.writeFile(file, 'price=X\nprice=X\nother=Y\n', 'utf8');

    const singleRes = await editFileTool.execute(
      { path: 'dollars.txt', target: 'other=Y', replacement: "other=$& $1 $$ $'" },
      ctx,
    );
    expect(singleRes.ok).toBe(true);

    const allRes = await editFileTool.execute(
      {
        path: 'dollars.txt',
        target: 'price=X',
        replacement: 'price=$&$$$1',
        replaceAll: true,
      },
      ctx,
    );
    expect(allRes.ok).toBe(true);
    expect(allRes.output).toBe(
      'Edited dollars.txt (2 replacement(s), -2/+2 lines)',
    );
    expect(await fs.readFile(file, 'utf8')).toBe(
      "price=$&$$$1\nprice=$&$$$1\nother=$& $1 $$ $'\n",
    );
  });

  it('counts non-overlapping occurrences and rejects ambiguous, missing, and no-op edits', async () => {
    const file = path.join(tmpDir, 'repeat.txt');
    await fs.writeFile(file, 'aaaa\n', 'utf8');

    const ambiguous = await editFileTool.execute(
      { path: 'repeat.txt', target: 'aa', replacement: 'b' },
      ctx,
    );
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.output).toMatch(/2 occurrences/i);

    const nonOverlap = await editFileTool.execute(
      { path: 'repeat.txt', target: 'aaa', replacement: 'b', replaceAll: true },
      ctx,
    );
    expect(nonOverlap.ok).toBe(true);
    expect(nonOverlap.output).toBe(
      'Edited repeat.txt (1 replacement(s), -1/+1 lines)',
    );
    expect(await fs.readFile(file, 'utf8')).toBe('ba\n');

    const missing = await editFileTool.execute(
      { path: 'repeat.txt', target: 'zzz', replacement: 'x' },
      ctx,
    );
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/not found/i);

    const noop = await editFileTool.execute(
      { path: 'repeat.txt', target: 'ba', replacement: 'ba' },
      ctx,
    );
    expect(noop.ok).toBe(false);
    expect(noop.output).toMatch(/identical|no-op/i);

    // Normalized no-op on CRLF file
    const crlf = path.join(tmpDir, 'crlf-noop.txt');
    await fs.writeFile(crlf, 'a\r\nb\r\n', 'utf8');
    const crlfNoop = await editFileTool.execute(
      { path: 'crlf-noop.txt', target: 'a\nb', replacement: 'a\r\nb' },
      ctx,
    );
    expect(crlfNoop.ok).toBe(false);
    expect(crlfNoop.output).toMatch(/identical|no-op/i);
  });

  it('rejects missing files, directories, > 1 MB files, binary files, and non-UTF-8 files', async () => {
    const missing = await editFileTool.execute(
      { path: 'does-not-exist.txt', target: 'a', replacement: 'b' },
      ctx,
    );
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/not found/i);
    // Never creates missing files
    await expect(
      fs.stat(path.join(tmpDir, 'does-not-exist.txt')),
    ).rejects.toThrow();

    await fs.mkdir(path.join(tmpDir, 'subdir'));
    const dirRes = await editFileTool.execute(
      { path: 'subdir', target: 'a', replacement: 'b' },
      ctx,
    );
    expect(dirRes.ok).toBe(false);
    expect(dirRes.output).toMatch(/not a regular file/i);

    const exactFile = path.join(tmpDir, 'exact.txt');
    const exactBuf = Buffer.alloc(MAX_EDIT_FILE_BYTES, 0x61);
    exactBuf[0] = 0x78; // 'x'
    await fs.writeFile(exactFile, exactBuf);
    const exactRes = await editFileTool.execute(
      { path: 'exact.txt', target: 'xaa', replacement: 'ybb' },
      ctx,
    );
    expect(exactRes.ok).toBe(true);

    const bigFile = path.join(tmpDir, 'big.txt');
    await fs.writeFile(bigFile, Buffer.alloc(MAX_EDIT_FILE_BYTES + 1, 0x61));
    const bigRes = await editFileTool.execute(
      { path: 'big.txt', target: 'aaa', replacement: 'bbb' },
      ctx,
    );
    expect(bigRes.ok).toBe(false);
    expect(bigRes.output).toMatch(/limit/i);

    const binFile = path.join(tmpDir, 'image.bin');
    await fs.writeFile(binFile, Buffer.from([0x41, 0x42, 0x00, 0x43]));
    const binRes = await editFileTool.execute(
      { path: 'image.bin', target: 'AB', replacement: 'XY' },
      ctx,
    );
    expect(binRes.ok).toBe(false);
    expect(binRes.output).toMatch(/binary/i);

    const shiftJisFile = path.join(tmpDir, 'sjis.txt');
    // Shift-JIS bytes for "あ" (0x82 0xA0), invalid UTF-8
    await fs.writeFile(shiftJisFile, Buffer.from([0x61, 0x82, 0xa0, 0x62]));
    const utf8Res = await editFileTool.execute(
      { path: 'sjis.txt', target: 'a', replacement: 'c' },
      ctx,
    );
    expect(utf8Res.ok).toBe(false);
    expect(utf8Res.output).toMatch(/UTF-8/i);
  });

  it('blocks .env files, workspace escapes, and symlink escapes', async () => {
    await fs.writeFile(path.join(tmpDir, '.env'), 'SECRET=1\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.local'), 'SECRET=2\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.example'), 'SECRET=placeholder\n', 'utf8');

    const envRes = await editFileTool.execute(
      { path: '.env', target: '1', replacement: '9' },
      ctx,
    );
    expect(envRes.ok).toBe(false);
    expect(envRes.output).toMatch(/blocked/i);

    const envLocalRes = await editFileTool.execute(
      { path: '.env.local', target: '2', replacement: '9' },
      ctx,
    );
    expect(envLocalRes.ok).toBe(false);

    const exampleRes = await editFileTool.execute(
      { path: '.env.example', target: 'placeholder', replacement: 'sample' },
      ctx,
    );
    expect(exampleRes.ok).toBe(true);

    const parentEscape = await editFileTool.execute(
      { path: '../outside.txt', target: 'a', replacement: 'b' },
      ctx,
    );
    expect(parentEscape.ok).toBe(false);
    expect(parentEscape.output).toMatch(/escapes workspace root/i);

    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takt-edit-out-'));
    try {
      await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'secret\n', 'utf8');
      const linkDir = path.join(tmpDir, 'escape-dir');
      try {
        await fs.symlink(
          outsideDir,
          linkDir,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        const escapeLinkRes = await editFileTool.execute(
          { path: 'escape-dir/secret.txt', target: 'secret', replacement: 'pwn' },
          ctx,
        );
        expect(escapeLinkRes.ok).toBe(false);
        expect(escapeLinkRes.output).toMatch(/escapes workspace root/i);
      } catch (err: unknown) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code)
            : '';
        if (code !== 'EPERM') {
          throw err;
        }
      }

      const envLink = path.join(tmpDir, 'alias.txt');
      try {
        await fs.symlink(path.join(tmpDir, '.env'), envLink, 'file');
        const envLinkRes = await editFileTool.execute(
          { path: 'alias.txt', target: '1', replacement: '9' },
          ctx,
        );
        expect(envLinkRes.ok).toBe(false);
        expect(envLinkRes.output).toMatch(/blocked/i);
      } catch (err: unknown) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code)
            : '';
        if (code !== 'EPERM') {
          throw err;
        }
      }
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});
