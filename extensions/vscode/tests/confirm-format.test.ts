import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PendingConfirmationView } from '../src/protocol.js';
import { formatConfirmationCard } from '../src/webview/confirm-format.js';

describe('formatConfirmationCard', () => {
  it('preserves the complete web_search query without truncating at 120 chars', () => {
    const longQuery =
      'site:developer.mozilla.org WebAssembly Memory64 specification details and browser compatibility flags across Chromium Firefox Safari 2026 release notes';
    expect(longQuery.length).toBeGreaterThan(120);

    const confirmation: PendingConfirmationView = {
      requestId: 'req-search',
      toolName: 'web_search',
      createdAt: 1000,
      preview: {
        kind: 'web_search',
        query: longQuery,
      },
    };

    const view = formatConfirmationCard(confirmation);
    expect(view.requestId).toBe('req-search');
    expect(view.badge).toBe('web_search');
    expect(view.warnings).toEqual([]);
    expect(view.details).toEqual([
      {
        label: 'Query',
        value: longQuery,
        monospace: false,
      },
    ]);
  });

  it('preserves the complete web_fetch URL without truncating at 120 chars', () => {
    const longUrl =
      'https://example.com/api/v2/documentation/resources/very-long-endpoint-path/with/many/segments?query=alpha&filter=beta&token_param=gamma&format=json&include=metadata';
    expect(longUrl.length).toBeGreaterThan(120);

    const confirmation: PendingConfirmationView = {
      requestId: 'req-fetch',
      toolName: 'web_fetch',
      createdAt: 1000,
      preview: {
        kind: 'web_fetch',
        url: longUrl,
        maxChars: 8000,
      },
    };

    const view = formatConfirmationCard(confirmation);
    expect(view.badge).toBe('web_fetch');
    expect(view.details).toEqual([
      {
        label: 'URL',
        value: longUrl,
        monospace: true,
      },
      {
        label: 'Max chars',
        value: '8000',
        monospace: true,
      },
    ]);
  });

  it('preserves the complete run_command string without truncation', () => {
    const fullCommand =
      'npm --prefix extensions/vscode run typecheck && npm --prefix extensions/vscode test && node -e "console.log(\'done-verifying-very-long-command-line-over-one-hundred-twenty-characters\')"';
    expect(fullCommand.length).toBeGreaterThan(120);

    const confirmation: PendingConfirmationView = {
      requestId: 'req-cmd',
      toolName: 'run_command',
      createdAt: 1000,
      preview: {
        kind: 'run_command',
        command: fullCommand,
        timeoutMs: 15000,
      },
    };

    const view = formatConfirmationCard(confirmation);
    expect(view.badge).toBe('run_command');
    expect(view.codeBlock).toEqual({
      label: 'Command',
      text: fullCommand,
    });
    expect(view.details).toEqual([
      {
        label: 'Timeout',
        value: '15000 ms',
        monospace: true,
      },
    ]);
  });

  it('renders bounded edit_file diff lines, total line counts, and explicit replaceAll warning', () => {
    const manyRemoved = Array.from({ length: 15 }, (_, i) => `old line ${i + 1}`);
    const manyAdded = Array.from({ length: 12 }, (_, i) => `new line ${i + 1}`);

    const confirmation: PendingConfirmationView = {
      requestId: 'req-edit',
      toolName: 'edit_file',
      createdAt: 1000,
      preview: {
        kind: 'edit_file',
        path: 'src/app.ts',
        replaceAll: true,
        targetLines: manyRemoved,
        targetTotalLines: 15,
        targetTruncated: true,
        replacementLines: manyAdded,
        replacementTotalLines: 12,
        replacementTruncated: true,
      },
    };

    const view = formatConfirmationCard(confirmation);
    expect(view.badge).toBe('edit_file');
    expect(view.warnings).toHaveLength(1);
    expect(view.warnings[0]).toContain('replaceAll');
    expect(view.details).toEqual([
      { label: 'Path', value: 'src/app.ts', monospace: true },
      {
        label: 'Line counts',
        value: '-15 lines / +12 lines',
        monospace: true,
      },
    ]);

    const removedLines = view.diffLines.filter((l) => l.kind === 'removed');
    const addedLines = view.diffLines.filter((l) => l.kind === 'added');
    const metaLines = view.diffLines.filter((l) => l.kind === 'meta');
    expect(removedLines).toHaveLength(10);
    expect(addedLines).toHaveLength(10);
    expect(metaLines).toHaveLength(2);
    expect(metaLines[0]?.text).toContain('5 more removed lines omitted (15 lines total)');
    expect(metaLines[1]?.text).toContain('2 more added lines omitted (12 lines total)');
  });

  it('omits replaceAll warning when replaceAll is false', () => {
    const confirmation: PendingConfirmationView = {
      requestId: 'req-edit-single',
      toolName: 'edit_file',
      createdAt: 1000,
      preview: {
        kind: 'edit_file',
        path: 'src/one.ts',
        replaceAll: false,
        targetLines: ['const a = 1;'],
        targetTotalLines: 1,
        targetTruncated: false,
        replacementLines: ['const a = 2;'],
        replacementTotalLines: 1,
        replacementTruncated: false,
      },
    };

    const view = formatConfirmationCard(confirmation);
    expect(view.warnings).toEqual([]);
    expect(view.diffLines).toEqual([
      { kind: 'removed', prefix: '-', text: 'const a = 1;' },
      { kind: 'added', prefix: '+', text: 'const a = 2;' },
    ]);
  });

  it('formats write_file with path and UTF-8 line/byte summary without dumping raw content', () => {
    const confirmation: PendingConfirmationView = {
      requestId: 'req-write',
      toolName: 'write_file',
      createdAt: 1000,
      preview: {
        kind: 'write_file',
        path: 'docs/notes.md',
        lineCount: 42,
        byteCount: 1337,
      },
    };

    const view = formatConfirmationCard(confirmation);
    expect(view.badge).toBe('write_file');
    expect(view.codeBlock).toBeUndefined();
    expect(view.diffLines).toEqual([]);
    expect(view.details).toEqual([
      { label: 'Path', value: 'docs/notes.md', monospace: true },
      { label: 'Summary', value: '42 lines, 1337 bytes', monospace: true },
    ]);
  });

  it('keeps webview/main.ts strictly free of innerHTML and insertAdjacentHTML', () => {
    const mainSource = readFileSync(
      path.join(__dirname, '..', 'src', 'webview', 'main.ts'),
      'utf8',
    );
    expect(mainSource).not.toMatch(/innerHTML/i);
    expect(mainSource).not.toMatch(/insertAdjacentHTML/i);
  });
});
