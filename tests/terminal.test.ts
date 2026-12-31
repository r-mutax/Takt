import { describe, expect, it } from 'vitest';
import {
  ASCII_SYMBOLS,
  UNICODE_SYMBOLS,
  brand,
  createStreamSanitizer,
  createTerminalStyles,
  danger,
  detectTerminalCapabilities,
  getTerminalSymbols,
  muted,
  ok,
  sanitizeTerminalText,
  warn,
} from '../src/ui/terminal.js';

describe('detectTerminalCapabilities', () => {
  it('enforces strict color precedence: noColor > NO_COLOR > FORCE_COLOR > isTTY', () => {
    expect(
      detectTerminalCapabilities({
        isTTY: true,
        noColor: true,
        env: { FORCE_COLOR: '1' },
      }).colorEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        env: { NO_COLOR: '1', FORCE_COLOR: '1' },
      }).colorEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        env: { NO_COLOR: '' },
      }).colorEnabled,
    ).toBe(true);

    expect(
      detectTerminalCapabilities({
        isTTY: false,
        env: { FORCE_COLOR: '1' },
      }).colorEnabled,
    ).toBe(true);

    expect(
      detectTerminalCapabilities({
        isTTY: false,
        env: { FORCE_COLOR: '0' },
      }).colorEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: false,
        env: { FORCE_COLOR: 'false' },
      }).colorEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: false,
        env: {},
      }).colorEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        env: {},
      }).colorEnabled,
    ).toBe(true);
  });

  it('falls back to ASCII on win32 without WT_SESSION, vscode, or non-dumb TERM', () => {
    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'win32',
        env: {},
      }).unicodeEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'win32',
        env: { TERM: 'dumb' },
      }).unicodeEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'win32',
        env: { WT_SESSION: 'guid-123' },
      }).unicodeEnabled,
    ).toBe(true);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'win32',
        env: { TERM_PROGRAM: 'vscode' },
      }).unicodeEnabled,
    ).toBe(true);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'win32',
        env: { TERM: 'xterm-256color' },
      }).unicodeEnabled,
    ).toBe(true);

    expect(
      detectTerminalCapabilities({
        isTTY: false,
        platform: 'win32',
        env: { WT_SESSION: 'guid-123' },
      }).unicodeEnabled,
    ).toBe(false);
  });

  it('detects Unicode on non-win32 platforms unless non-TTY or TERM=dumb', () => {
    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'linux',
        env: { TERM: 'xterm-256color' },
      }).unicodeEnabled,
    ).toBe(true);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'darwin',
        env: {},
      }).unicodeEnabled,
    ).toBe(true);

    expect(
      detectTerminalCapabilities({
        isTTY: true,
        platform: 'linux',
        env: { TERM: 'dumb' },
      }).unicodeEnabled,
    ).toBe(false);

    expect(
      detectTerminalCapabilities({
        isTTY: false,
        platform: 'linux',
        env: { TERM: 'xterm-256color' },
      }).unicodeEnabled,
    ).toBe(false);
  });

  it('clamps columns to [60, 100] with 80 default', () => {
    expect(detectTerminalCapabilities({ columns: 40 }).columns).toBe(60);
    expect(detectTerminalCapabilities({ columns: 72 }).columns).toBe(72);
    expect(detectTerminalCapabilities({ columns: 150 }).columns).toBe(100);
    expect(detectTerminalCapabilities({ columns: 0 }).columns).toBe(80);
    expect(detectTerminalCapabilities({ columns: Number.NaN }).columns).toBe(
      80,
    );
  });
});

describe('styles and symbols', () => {
  it('returns plain strings when colorEnabled is false', () => {
    expect(brand('Takt', false)).toBe('Takt');
    expect(muted('dim', false)).toBe('dim');
    expect(ok('pass', false)).toBe('pass');
    expect(warn('careful', false)).toBe('careful');
    expect(danger('stop', false)).toBe('stop');

    const styles = createTerminalStyles(false);
    expect(styles.brand('x')).toBe('x');
    expect(styles.muted('x')).toBe('x');
    expect(styles.ok('x')).toBe('x');
    expect(styles.warn('x')).toBe('x');
    expect(styles.danger('x')).toBe('x');
  });

  it('wraps strings with 16-color ANSI SGR when colorEnabled is true', () => {
    const styles = createTerminalStyles(true);
    expect(styles.brand('Takt')).toBe('\x1b[1;36mTakt\x1b[0m');
    expect(styles.muted('dim')).toBe('\x1b[2mdim\x1b[0m');
    expect(styles.ok('pass')).toBe('\x1b[32mpass\x1b[0m');
    expect(styles.warn('careful')).toBe('\x1b[33mcareful\x1b[0m');
    expect(styles.danger('stop')).toBe('\x1b[1;31mstop\x1b[0m');
  });

  it('selects Unicode or ASCII symbol sets', () => {
    expect(getTerminalSymbols(true)).toEqual(UNICODE_SYMBOLS);
    expect(getTerminalSymbols(false)).toEqual(ASCII_SYMBOLS);
    expect(ASCII_SYMBOLS.bar).toBe('|');
    expect(ASCII_SYMBOLS.spinnerFrames).toEqual(['|', '/', '-', '\\']);
  });
});

describe('sanitizeTerminalText', () => {
  it('strips CSI, OSC, DCS, and standalone ESC sequences', () => {
    const csi = 'hello \x1b[31mred\x1b[0m \x9b2Jworld';
    expect(sanitizeTerminalText(csi)).toBe('hello red world');

    const oscBel = 'click \x1b]8;;https://evil.example\x07here\x1b]8;;\x07 now';
    expect(sanitizeTerminalText(oscBel)).toBe('click here now');

    const oscSt = 'title \x1b]0;spoofed\x1b\\done \x9d1;x\x9cy';
    expect(sanitizeTerminalText(oscSt)).toBe('title done y');

    const standalone = 'a\x1bcb\x1b(Bc\x1b7d\x1b';
    expect(sanitizeTerminalText(standalone)).toBe('abcd');
  });

  it('neutralizes CR spoofing and C0/C1 control characters in single-line mode', () => {
    const crSpoof = 'echo safe\recho evil';
    expect(sanitizeTerminalText(crSpoof)).toBe('echo safe echo evil');

    const controls = 'a\x00b\x07c\x08d\n\te\x7ff\x85g\x9fh';
    expect(sanitizeTerminalText(controls)).toBe('a b c d e f g h');
  });

  it('normalizes CRLF/CR to LF and preserves newlines when preserveNewlines is true', () => {
    const input = 'echo 1\r\n\x1b[31mecho 2\x1b[0m\recho 3\t\x08ok';
    expect(sanitizeTerminalText(input, { preserveNewlines: true })).toBe(
      'echo 1\necho 2\necho 3  ok',
    );
  });
});

describe('createStreamSanitizer', () => {
  it('strips 7-bit ESC CSI, OSC, DCS, SOS, PM, APC, and standalone sequences across chunk boundaries', () => {
    const sanitizer = createStreamSanitizer();
    const payload =
      'A\x1b[31mB\x1b[0m' +
      '\x1b]0;spoofed title\x07C' +
      '\x1b]8;;https://evil.example\x1b\\D\x1b]8;;\x9cE' +
      '\x1bP+q544e\x1b\\F' +
      '\x1bXsos-data\x1b\\G' +
      '\x1b^pm-data\x1b\\H' +
      '\x1b_apc-data\x1b\\I' +
      '\x1bcJ\x1b(BK\x1b#8L';

    let out = '';
    for (const ch of payload) {
      out += sanitizer.push(ch);
    }
    out += sanitizer.flush();

    expect(out).toBe('ABCDEFGHIJKL');
  });

  it('strips 8-bit C1 CSI, OSC, DCS, SOS, PM, and APC sequences split across chunks', () => {
    const sanitizer = createStreamSanitizer();
    const chunks = [
      'start\x9b',
      '2J-',
      '\x9d0;title',
      '\x9c-',
      '\x90dcs\x1b',
      '\\-',
      '\x98sos',
      '\x9c-',
      '\x9epm\x1b',
      '\\-',
      '\x9fapc',
      '\x9cend',
    ];

    let out = '';
    for (const chunk of chunks) {
      out += sanitizer.push(chunk);
    }
    out += sanitizer.flush();

    expect(out).toBe('start-----end');
  });

  it('caps incomplete escape buffer at 64 chars and discards incomplete sequences on overflow and flush()', () => {
    // Valid 64-char CSI sequence is stripped cleanly
    const valid64 = createStreamSanitizer();
    const csi64 = `\x1b[${'1'.repeat(61)}m`;
    expect(csi64.length).toBe(64);
    expect(valid64.push(`ok${csi64}done`) + valid64.flush()).toBe('okdone');

    // Unclosed >64-char OSC sequence overflows at 64 chars, discards buffer without leaking ESC, and lets following text stream
    const overflow = createStreamSanitizer();
    const unclosedOsc = `pre\x1b]${'a'.repeat(62)}post`;
    const overflowOut = overflow.push(unclosedOsc) + overflow.flush();
    expect(overflowOut).toBe('prepost');
    expect(overflowOut).not.toContain('\x1b');

    // Incomplete sequence <64 chars at end of stream is discarded on flush() and sanitizer resets cleanly
    const truncated = createStreamSanitizer();
    expect(truncated.push('hello\x1b[31')).toBe('hello');
    expect(truncated.flush()).toBe('');
    expect(truncated.push('next')).toBe('next');

    // Incomplete 8-bit C1 sequence is also discarded on flush()
    const truncatedC1 = createStreamSanitizer();
    expect(truncatedC1.push('hi\x9d0;unclosed')).toBe('hi');
    expect(truncatedC1.flush()).toBe('');
  });

  it('normalizes cross-chunk CRLF and bare CR to LF via pendingCr and flushes trailing CR', () => {
    const s1 = createStreamSanitizer();
    expect(s1.push('line1\r')).toBe('line1');
    expect(s1.push('\nline2')).toBe('\nline2');
    expect(s1.flush()).toBe('');

    // Bare CR across chunks prevents line-overwrite spoofing
    const s2 = createStreamSanitizer();
    expect(s2.push('echo safe\r')).toBe('echo safe');
    expect(s2.push('echo evil')).toBe('\necho evil');
    expect(s2.flush()).toBe('');

    // Trailing CR flushed at end of stream
    const s3 = createStreamSanitizer();
    expect(s3.push('tail\r')).toBe('tail');
    expect(s3.flush()).toBe('\n');
    expect(s3.flush()).toBe('');

    // CR followed by stripped ESC followed by LF collapses to single LF
    const s4 = createStreamSanitizer();
    expect(s4.push('a\r\x1b[31m')).toBe('a');
    expect(s4.push('\nb')).toBe('\nb');
    expect(s4.flush()).toBe('');

    // Consecutive CRs emit separate LFs
    const s5 = createStreamSanitizer();
    expect(s5.push('a\r\r\nb') + s5.flush()).toBe('a\n\nb');
  });

  it('preserves tabs, newlines, and Unicode while dropping dangerous C0/DEL/C1 controls', () => {
    const sanitizer = createStreamSanitizer();
    const out =
      sanitizer.push('hello\tworld\n日本語🚀\x00\x07\x08\x0c\x7f\x85end') +
      sanitizer.flush();
    expect(out).toBe('hello\tworld\n日本語🚀end');
  });
});
