import { describe, expect, it } from 'vitest';
import {
  formatConfirmCard,
  formatConfirmPrompt,
  formatError,
  formatPrompt,
  formatStartupBanner,
  formatToolCall,
  formatToolResult,
  formatTurnFooter,
  formatUnknownCommand,
} from '../src/ui/renderer.js';
import { Spinner, type SpinnerTimerHandle } from '../src/ui/spinner.js';
import type { TerminalCapabilities } from '../src/ui/terminal.js';

const TTY_CAPS: TerminalCapabilities = {
  isTTY: true,
  stderrIsTTY: true,
  colorEnabled: true,
  unicodeEnabled: true,
  columns: 80,
};

const PLAIN_CAPS: TerminalCapabilities = {
  isTTY: false,
  stderrIsTTY: false,
  colorEnabled: false,
  unicodeEnabled: false,
  columns: 80,
};

const ANSI_RE = /\x1b/;

describe('UI renderer', () => {
  it('renders styled left-bar startup banner in TTY mode and plain text otherwise', () => {
    const ttyBanner = formatStartupBanner(
      {
        version: '0.1.0',
        model: 'gemini-flash-latest',
        workspaceRoot: '/home/dev/takt',
        tokenBudget: 50000,
      },
      TTY_CAPS,
    );
    expect(ttyBanner).toContain('┃');
    expect(ttyBanner).toContain('Takt v0.1.0');
    expect(ttyBanner).toContain('workspace: takt');
    expect(ttyBanner).toContain('50,000 tok');
    expect(ttyBanner).not.toMatch(/[╮┐╯┘]/);

    const plainBanner = formatStartupBanner(
      {
        version: '0.1.0',
        model: 'gemini-flash-latest',
        workspaceRoot: 'C:\\src\\takt',
        tokenBudget: 50000,
      },
      PLAIN_CAPS,
    );
    expect(plainBanner).not.toMatch(ANSI_RE);
    expect(plainBanner).toContain('Takt v0.1.0');
    expect(plainBanner).toContain('50,000 tokens');

    expect(formatPrompt(PLAIN_CAPS)).toBe('takt> ');
    expect(formatPrompt(TTY_CAPS)).toContain('\x1b[1;36mtakt>\x1b[0m');
  });

  it('redacts write_file.content in formatToolCall using UTF-8 byte length and sanitizes args', () => {
    const plainCall = formatToolCall(
      'write_file',
      {
        path: 'src/a.ts',
        content: 'あいう\nsecret-payload',
      },
      PLAIN_CAPS,
    );
    expect(plainCall).not.toMatch(ANSI_RE);
    expect(plainCall).toMatch(/^\[tool\] write_file\(/);
    expect(plainCall).toContain('<2 lines, 24 bytes>');
    expect(plainCall).not.toContain('secret-payload');

    const ttyCall = formatToolCall(
      'read_file',
      { path: 'foo\x1b[31mbar\rspoof' },
      TTY_CAPS,
    );
    expect(ttyCall).toContain('▸');
    expect(ttyCall).toContain('foobar spoof');
    expect(ttyCall).not.toContain('\r');
    expect(ttyCall).not.toContain('\x1b[31m');
  });

  it('formats tool results with generic ok/error, truncated flag, and 120-char sanitized preview', () => {
    const longOutput = `line1\r\n\x1b[31m${'x'.repeat(200)}\x1b[0m`;
    const plain = formatToolResult(
      'read_file',
      { ok: true, output: longOutput, truncated: true },
      PLAIN_CAPS,
    );
    expect(plain).not.toMatch(ANSI_RE);
    expect(plain).toMatch(/^\[tool\] read_file -> ok \(truncated\): /);
    const preview = plain.split(': ')[1] ?? '';
    expect(preview.trimEnd().length).toBeLessThanOrEqual(120);
    expect(preview).toContain('...');

    const ttyErr = formatToolResult(
      'run_command',
      { ok: false, output: 'failed' },
      TTY_CAPS,
    );
    expect(ttyErr).toContain('✖');
    expect(ttyErr).toContain('error');
    expect(ttyErr).toContain('failed');
  });

  it('redacts write_file.content in formatConfirmCard and never dumps raw content', () => {
    const card = formatConfirmCard(
      'write_file',
      {
        path: 'src/\x1b[31msecret.ts',
        content: 'const secret = "TOP_SECRET";\nexport default secret;',
      },
      TTY_CAPS,
    );
    expect(card).toContain('CONFIRM: write_file');
    expect(card).toContain('path:    src/secret.ts');
    expect(card).toContain('content: 2 lines (51 bytes)');
    expect(card).not.toContain('TOP_SECRET');
    expect(card).not.toContain('\x1b[31m');
  });

  it('renders complete sanitized multi-line and long run_command confirm cards without truncation', () => {
    const longToken = 'arg-'.repeat(45) + 'END_MARKER';
    const multiLine = `echo first\r\n\x1b[31mecho second\x1b[0m\recho third ${longToken}`;

    const caps60: TerminalCapabilities = { ...TTY_CAPS, columns: 60 };
    const card = formatConfirmCard(
      'run_command',
      { command: multiLine, timeoutMs: 15000 },
      caps60,
    );

    expect(card).toContain('CONFIRM: run_command');
    expect(card).toContain('echo first');
    expect(card).toContain('echo second');
    expect(card).toContain('echo third');
    expect(card).toContain('timeout: 15000ms');
    expect(card).not.toContain('\r');
    expect(card).not.toContain('\x1b[31m');

    // Every body line respects 60-column cap (excluding ANSI codes) and preserves every char
    const visibleLines = card
      .trimEnd()
      .split('\n')
      .map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''));
    for (const visible of visibleLines) {
      expect(visible.length).toBeLessThanOrEqual(60);
    }
    const reconstructed = visibleLines
      .filter((line) => !line.includes('CONFIRM:') && !line.includes('timeout:'))
      .map((line) => line.replace(/^\s*┃\s(?:command:\s|\s{9})/, ''))
      .join('');
    expect(reconstructed).toContain(longToken);

    const plainFallback = formatConfirmCard(
      'custom_tool',
      { target: 'foo\x1b[32mbar' },
      PLAIN_CAPS,
    );
    expect(plainFallback).not.toMatch(ANSI_RE);
    expect(plainFallback).toContain('| ! CONFIRM: custom_tool');
    expect(plainFallback).toContain('target');
    expect(plainFallback).toContain('foobar');
  });

  it('formats confirmation prompt differently in TTY vs plain mode', () => {
    expect(formatConfirmPrompt('run_command', PLAIN_CAPS)).toBe(
      '[confirm] Approve run_command? [y/N]: ',
    );
    const ttyPrompt = formatConfirmPrompt('run_command', TTY_CAPS);
    expect(ttyPrompt).toContain('Approve run_command? [y/N]: ');
    expect(ttyPrompt).not.toContain('[confirm]');
  });

  it('formats turn footer with thresholds, stopReason, and plain-mode format', () => {
    const baseUsage = {
      promptTokens: 1420,
      candidatesTokens: 285,
      totalTokens: 1705,
    };

    const plainNormal = formatTurnFooter(
      {
        steps: 3,
        maxSteps: 10,
        stopReason: 'completed',
        turnUsage: baseUsage,
        sessionTotal: 4205,
        budget: 50000,
      },
      PLAIN_CAPS,
    );
    expect(plainNormal).toBe(
      '[tokens: in=1420, out=285, session=4205 / 50000 (8%) | steps: 3/10]\n',
    );

    const plainAbnormal = formatTurnFooter(
      {
        steps: 10,
        maxSteps: 10,
        stopReason: 'max_steps',
        turnUsage: baseUsage,
        sessionTotal: 42500,
        budget: 50000,
      },
      PLAIN_CAPS,
    );
    expect(plainAbnormal).toBe(
      '[tokens: in=1420, out=285, session=42500 / 50000 (85%) | steps: 10/10 | stopped: max_steps]\n',
    );

    const zeroBudget = formatTurnFooter(
      {
        steps: 1,
        maxSteps: 5,
        stopReason: 'completed',
        turnUsage: baseUsage,
        sessionTotal: 100,
        budget: 0,
      },
      PLAIN_CAPS,
    );
    expect(zeroBudget).toContain('(0%)');

    const warnFooter = formatTurnFooter(
      {
        steps: 4,
        maxSteps: 10,
        stopReason: 'completed',
        turnUsage: baseUsage,
        sessionTotal: 40000,
        budget: 50000,
      },
      TTY_CAPS,
    );
    expect(warnFooter).toContain('\x1b[33m40,000/50,000 (80%)\x1b[0m');

    const dangerFooter = formatTurnFooter(
      {
        steps: 5,
        maxSteps: 10,
        stopReason: 'token_budget',
        turnUsage: baseUsage,
        sessionTotal: 50000,
        budget: 50000,
      },
      TTY_CAPS,
    );
    expect(dangerFooter).toContain('\x1b[1;31m50,000/50,000 (100%)\x1b[0m');
    expect(dangerFooter).toContain('stopped: token_budget');
  });

  it('formats errors and unknown command hints with sanitization', () => {
    const plainErr = formatError('boom\x1b[31m!', PLAIN_CAPS);
    expect(plainErr).toBe('Error: boom!\n');

    const ttyErr = formatError('bad\x07input', TTY_CAPS);
    expect(ttyErr).toContain('✖ Error:');
    expect(ttyErr).toContain('bad input');

    const unknown = formatUnknownCommand('/usag\x1b[31m', '/usage', TTY_CAPS);
    expect(unknown).toContain('Unknown command "/usag"');
    expect(unknown).toContain('Try: /usage');
    expect(unknown).toContain('prefix with a space for a literal prompt');

    const unknownPlain = formatUnknownCommand('/xyz', undefined, PLAIN_CAPS);
    expect(unknownPlain).not.toMatch(ANSI_RE);
    expect(unknownPlain).toContain('ERR Unknown command "/xyz". (type /help');
  });
});

describe('Spinner', () => {
  it('is a strict no-op when stderrIsTTY is false', () => {
    const writes: string[] = [];
    let intervalCalled = false;
    let clearCalled = false;

    const spinner = new Spinner({
      stderrIsTTY: false,
      unicodeEnabled: false,
      write: (text) => writes.push(text),
      setInterval: () => {
        intervalCalled = true;
        return {};
      },
      clearInterval: () => {
        clearCalled = true;
      },
    });

    spinner.start(1, 10);
    expect(spinner.isRunning).toBe(false);
    spinner.stop();

    expect(writes).toEqual([]);
    expect(intervalCalled).toBe(false);
    expect(clearCalled).toBe(false);
  });

  it('calls unref on timer, ticks with elapsed seconds, and clears line on stop', () => {
    const writes: string[] = [];
    let nowMs = 1000;
    let tickCallback: (() => void) | undefined;
    let unrefCount = 0;
    let clearedCount = 0;
    let scheduledMs = 0;

    const fakeHandle: SpinnerTimerHandle = {
      unref: () => {
        unrefCount += 1;
      },
    };

    const spinner = new Spinner({
      stderrIsTTY: true,
      unicodeEnabled: true,
      colorEnabled: false,
      write: (text) => writes.push(text),
      now: () => nowMs,
      setInterval: (fn, ms) => {
        tickCallback = fn;
        scheduledMs = ms;
        return fakeHandle;
      },
      clearInterval: () => {
        clearedCount += 1;
      },
    });

    spinner.start(2, 10);
    expect(spinner.isRunning).toBe(true);
    expect(scheduledMs).toBe(100);
    expect(unrefCount).toBe(1);
    expect(writes[0]).toBe('\r\x1b[2K⠋ Thinking... (step 2/10 · 0.0s)');

    nowMs = 2400;
    tickCallback?.();
    expect(writes[1]).toBe('\r\x1b[2K⠙ Thinking... (step 2/10 · 1.4s)');

    spinner.stop();
    expect(spinner.isRunning).toBe(false);
    expect(clearedCount).toBe(1);
    expect(writes[2]).toBe('\r\x1b[2K');

    // Second stop is a safe no-op
    spinner.stop();
    expect(clearedCount).toBe(1);
    expect(writes).toHaveLength(3);
  });

  it('uses ASCII frames and separator when unicodeEnabled is false', () => {
    const writes: string[] = [];
    let tickCallback: (() => void) | undefined;

    const spinner = new Spinner({
      stderrIsTTY: true,
      unicodeEnabled: false,
      colorEnabled: false,
      write: (text) => writes.push(text),
      now: () => 500,
      setInterval: (fn) => {
        tickCallback = fn;
        return { unref: () => {} };
      },
      clearInterval: () => {},
    });

    spinner.start(1, 5);
    tickCallback?.();
    spinner.stop();

    expect(writes[0]).toBe('\r\x1b[2K| Thinking... (step 1/5 - 0.0s)');
    expect(writes[1]).toBe('\r\x1b[2K/ Thinking... (step 1/5 - 0.0s)');
    expect(writes[2]).toBe('\r\x1b[2K');
  });
});
