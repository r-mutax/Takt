/**
 * Terminal capability detection, 16-color ANSI helpers, symbol sets,
 * and terminal escape / control-character sanitization.
 */

export interface TerminalCapabilities {
  isTTY: boolean;
  stderrIsTTY: boolean;
  colorEnabled: boolean;
  unicodeEnabled: boolean;
  columns: number;
}

export interface DetectTerminalCapabilitiesOptions {
  isTTY?: boolean;
  stderrIsTTY?: boolean;
  columns?: number;
  noColor?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface TerminalStyles {
  brand: (text: string) => string;
  muted: (text: string) => string;
  ok: (text: string) => string;
  warn: (text: string) => string;
  danger: (text: string) => string;
}

export interface TerminalSymbols {
  bar: string;
  rule: string;
  call: string;
  ok: string;
  error: string;
  warn: string;
  spinnerFrames: readonly string[];
}

export interface SanitizeTerminalTextOptions {
  preserveNewlines?: boolean;
}

export const UNICODE_SYMBOLS: TerminalSymbols = {
  bar: '┃',
  rule: '─',
  call: '▸',
  ok: '✔',
  error: '✖',
  warn: '⚠',
  spinnerFrames: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
};

export const ASCII_SYMBOLS: TerminalSymbols = {
  bar: '|',
  rule: '-',
  call: '>',
  ok: 'OK',
  error: 'ERR',
  warn: '!',
  spinnerFrames: ['|', '/', '-', '\\'],
};

const MIN_COLUMNS = 60;
const MAX_COLUMNS = 100;
const DEFAULT_COLUMNS = 80;

const ANSI_RESET = '\x1b[0m';

function wrapAnsi(code: string, text: string, colorEnabled: boolean): string {
  return colorEnabled ? `\x1b[${code}m${text}${ANSI_RESET}` : text;
}

/** Formats text in bold cyan when color is enabled. */
export function brand(text: string, colorEnabled: boolean): string {
  return wrapAnsi('1;36', text, colorEnabled);
}

/** Formats text in dim style when color is enabled. */
export function muted(text: string, colorEnabled: boolean): string {
  return wrapAnsi('2', text, colorEnabled);
}

/** Formats text in green when color is enabled. */
export function ok(text: string, colorEnabled: boolean): string {
  return wrapAnsi('32', text, colorEnabled);
}

/** Formats text in yellow when color is enabled. */
export function warn(text: string, colorEnabled: boolean): string {
  return wrapAnsi('33', text, colorEnabled);
}

/** Formats text in bold red when color is enabled. */
export function danger(text: string, colorEnabled: boolean): string {
  return wrapAnsi('1;31', text, colorEnabled);
}

/** Returns bound semantic 16-color style helpers for the given color setting. */
export function createTerminalStyles(colorEnabled: boolean): TerminalStyles {
  return {
    brand: (text: string) => brand(text, colorEnabled),
    muted: (text: string) => muted(text, colorEnabled),
    ok: (text: string) => ok(text, colorEnabled),
    warn: (text: string) => warn(text, colorEnabled),
    danger: (text: string) => danger(text, colorEnabled),
  };
}

/** Returns Unicode or ASCII symbol set based on `unicodeEnabled`. */
export function getTerminalSymbols(unicodeEnabled: boolean): TerminalSymbols {
  return unicodeEnabled ? UNICODE_SYMBOLS : ASCII_SYMBOLS;
}

function clampColumns(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_COLUMNS;
  }
  return Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.floor(raw)));
}

function resolveColorEnabled(
  isTTY: boolean,
  noColor: boolean,
  env: NodeJS.ProcessEnv,
): boolean {
  if (noColor) {
    return false;
  }
  if (typeof env.NO_COLOR === 'string' && env.NO_COLOR.length > 0) {
    return false;
  }
  const forceColor = env.FORCE_COLOR;
  if (
    typeof forceColor === 'string' &&
    forceColor.length > 0 &&
    forceColor !== '0' &&
    forceColor.toLowerCase() !== 'false'
  ) {
    return true;
  }
  return isTTY;
}

function resolveUnicodeEnabled(
  isTTY: boolean,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): boolean {
  if (!isTTY) {
    return false;
  }
  if (platform === 'win32') {
    return (
      Boolean(env.WT_SESSION) ||
      env.TERM_PROGRAM === 'vscode' ||
      (Boolean(env.TERM) && env.TERM !== 'dumb')
    );
  }
  return env.TERM !== 'dumb';
}

/**
 * Detects terminal capabilities with strict color precedence and Windows
 * PowerShell 5.1 ASCII fallback when modern terminal signals are absent.
 */
export function detectTerminalCapabilities(
  options: DetectTerminalCapabilitiesOptions = {},
): TerminalCapabilities {
  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY);
  const stderrIsTTY = options.stderrIsTTY ?? Boolean(process.stderr.isTTY);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const noColor = options.noColor ?? false;
  const columns = clampColumns(options.columns ?? process.stdout.columns);

  return {
    isTTY,
    stderrIsTTY,
    colorEnabled: resolveColorEnabled(isTTY, noColor, env),
    unicodeEnabled: resolveUnicodeEnabled(isTTY, env, platform),
    columns,
  };
}

// 7-bit and 8-bit OSC sequences (terminated by BEL, ST, or 0x9c)
const OSC_RE = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g;
// 7-bit and 8-bit DCS/SOS/PM/APC sequences
const STRING_ESC_RE = /(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x1b\\|\x9c)/g;
// 7-bit and 8-bit CSI sequences
const CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
// 3-byte and 2-byte standalone ESC sequences, plus any leftover lone ESC
const STANDALONE_ESC_RE = /\x1b(?:[()*+\-./#%][@-~]|[@-Z\\-_0-9a-z~=|}>])|\x1b/g;

/**
 * Strips ANSI CSI, OSC, and standalone ESC sequences and neutralizes C0/C1
 * control characters (`\r`, `\x00-\x1f`, `\x7f-\x9f`) to prevent terminal spoofing.
 */
export function sanitizeTerminalText(
  text: string,
  options: SanitizeTerminalTextOptions = {},
): string {
  const stripped = text
    .replace(OSC_RE, '')
    .replace(STRING_ESC_RE, '')
    .replace(CSI_RE, '')
    .replace(STANDALONE_ESC_RE, '');

  if (options.preserveNewlines) {
    return stripped
      .replace(/\r\n?/g, '\n')
      .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ');
  }

  return stripped
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
