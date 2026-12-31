import path from 'node:path';
import type { ExecutionMode, TokenUsage, ToolResult } from '../types.js';
import {
  createTerminalStyles,
  getTerminalSymbols,
  sanitizeTerminalText,
  type TerminalCapabilities,
} from './terminal.js';

const COMPACT_ARGS_MAX_CHARS = 120;
const TOOL_OUTPUT_PREVIEW_MAX_CHARS = 120;
const MAX_DIFF_SIDE_LINES = 10;
const DIFF_TRUNCATED_SUFFIX = '... [truncated]';
const COMMAND_LABEL = 'command: ';
const QUERY_LABEL = 'query:   ';
const URL_LABEL = 'url:     ';

export interface StartupBannerParams {
  version: string;
  model: string;
  workspaceRoot: string;
  tokenBudget: number;
  mode?: ExecutionMode;
}

export interface TurnFooterParams {
  steps: number;
  maxSteps: number;
  stopReason: 'completed' | 'max_steps' | 'token_budget' | 'aborted';
  turnUsage: TokenUsage;
  sessionTotal: number;
  budget: number;
}

function truncateInline(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars - 3)}...`;
}

function summarizeTextContent(content: string): {
  lines: number;
  bytes: number;
} {
  const bytes = Buffer.byteLength(content, 'utf8');
  const lines = content.length === 0 ? 0 : content.split(/\r\n|\r|\n/).length;
  return { lines, bytes };
}

function sanitizeArgValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return sanitizeTerminalText(value);
  }
  if (depth >= 4 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeArgValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[sanitizeTerminalText(key)] = sanitizeArgValue(entry, depth + 1);
  }
  return out;
}

function redactArgsForPreview(
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName === 'write_file' && typeof args.content === 'string') {
    const { lines, bytes } = summarizeTextContent(args.content);
    return {
      ...args,
      content: `<${lines} lines, ${bytes} bytes>`,
    };
  }
  if (toolName === 'edit_file') {
    const next = { ...args };
    if (typeof args.target === 'string') {
      const { lines, bytes } = summarizeTextContent(args.target);
      next.target = `<${lines} lines, ${bytes} bytes>`;
    }
    if (typeof args.replacement === 'string') {
      const { lines, bytes } = summarizeTextContent(args.replacement);
      next.replacement = `<${lines} lines, ${bytes} bytes>`;
    }
    return next;
  }
  return args;
}

function formatCompactArgs(
  toolName: string,
  args: Record<string, unknown>,
  maxChars = COMPACT_ARGS_MAX_CHARS,
): string {
  const redacted = sanitizeArgValue(redactArgsForPreview(toolName, args));
  let serialized: string;
  try {
    serialized = JSON.stringify(redacted);
  } catch {
    serialized = String(redacted);
  }
  return truncateInline(sanitizeTerminalText(serialized), maxChars);
}

function wrapLine(line: string, maxWidth: number): string[] {
  if (maxWidth <= 0 || line.length <= maxWidth) {
    return [line];
  }
  const chunks: string[] = [];
  let rest = line;
  while (rest.length > maxWidth) {
    const slice = rest.slice(0, maxWidth);
    const lastSpace = slice.lastIndexOf(' ');
    if (lastSpace > 0) {
      chunks.push(rest.slice(0, lastSpace));
      rest = rest.slice(lastSpace + 1);
    } else {
      chunks.push(slice);
      rest = rest.slice(maxWidth);
    }
  }
  if (rest.length > 0) {
    chunks.push(rest);
  }
  return chunks;
}

function appendWrappedField(
  bodyLines: string[],
  label: string,
  rawValue: string,
  caps: TerminalCapabilities,
): void {
  const sanitized = sanitizeTerminalText(rawValue, {
    preserveNewlines: true,
  });
  const indentPrefixWidth = caps.colorEnabled ? 4 : 2;
  const maxLineWidth = Math.max(
    20,
    caps.columns - indentPrefixWidth - label.length,
  );
  const continuationIndent = ' '.repeat(label.length);

  let isFirst = true;
  for (const logicalLine of sanitized.split('\n')) {
    for (const wrapped of wrapLine(logicalLine, maxLineWidth)) {
      const prefix = isFirst ? label : continuationIndent;
      bodyLines.push(`${prefix}${wrapped}`);
      isFirst = false;
    }
  }
}

/** Formats the interactive REPL prompt with an optional non-default mode badge. */
export function formatPrompt(
  caps: TerminalCapabilities,
  mode: ExecutionMode = 'default',
): string {
  const styles = createTerminalStyles(caps.colorEnabled);
  if (mode === 'default') {
    return `${styles.brand('takt>')} `;
  }
  const safeMode = sanitizeTerminalText(mode);
  return `${styles.brand('takt')}${styles.warn(`[${safeMode}]`)}${styles.brand('>')} `;
}

/** Formats the startup banner using open-right left-bar styling or plain text. */
export function formatStartupBanner(
  params: StartupBannerParams,
  caps: TerminalCapabilities,
): string {
  const version = sanitizeTerminalText(params.version);
  const model = sanitizeTerminalText(params.model);
  const mode = sanitizeTerminalText(params.mode ?? 'default');
  const workspaceName = sanitizeTerminalText(
    path.basename(params.workspaceRoot) || params.workspaceRoot,
  );
  const budgetFormatted = params.tokenBudget.toLocaleString('en-US');

  if (!caps.colorEnabled) {
    return `Takt v${version} (model: ${model}, mode: ${mode}, workspace: ${workspaceName}, budget: ${budgetFormatted} tokens). Type /help or /exit.\n`;
  }

  const styles = createTerminalStyles(true);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  const sep = caps.unicodeEnabled ? ' · ' : ' | ';
  const bar = styles.muted(sym.bar);

  return [
    `${bar} ${styles.brand(`Takt v${version}`)}`,
    `${bar} ${styles.muted(`model: ${model}${sep}mode: ${mode}${sep}workspace: ${workspaceName}${sep}budget: ${budgetFormatted} tok`)}`,
    `${bar} ${styles.muted(`/help commands${sep}/mode mode${sep}/usage tokens${sep}/clear reset${sep}/exit quit`)}`,
    '',
  ].join('\n');
}

function formatDiffLine(
  prefix: '- ' | '+ ',
  line: string,
  maxBodyWidth: number,
  lineStyle: (text: string) => string,
  warnStyle: (text: string) => string,
): string {
  const fullLine = `${prefix}${line}`;
  if (fullLine.length <= maxBodyWidth) {
    return lineStyle(fullLine);
  }
  const keepWidth = Math.max(
    prefix.length,
    maxBodyWidth - DIFF_TRUNCATED_SUFFIX.length,
  );
  return `${lineStyle(fullLine.slice(0, keepWidth))}${warnStyle(DIFF_TRUNCATED_SUFFIX)}`;
}

function appendEditDiffSide(
  bodyLines: string[],
  rawText: string,
  prefix: '- ' | '+ ',
  maxBodyWidth: number,
  lineStyle: (text: string) => string,
  warnStyle: (text: string) => string,
): void {
  if (rawText.length === 0) {
    return;
  }
  const sanitized = sanitizeTerminalText(rawText, { preserveNewlines: true });
  const allLines = sanitized.split('\n');
  const shown = allLines.slice(0, MAX_DIFF_SIDE_LINES);
  for (const line of shown) {
    bodyLines.push(
      formatDiffLine(prefix, line, maxBodyWidth, lineStyle, warnStyle),
    );
  }
  const omittedCount = allLines.length - shown.length;
  if (omittedCount > 0) {
    bodyLines.push(warnStyle(`... (+${omittedCount} more lines omitted)`));
  }
}

/** Formats a tool call preview, redacting `write_file.content` and `edit_file` payloads to line/byte counts. */
export function formatToolCall(
  name: string,
  args: Record<string, unknown>,
  caps: TerminalCapabilities,
): string {
  const safeName = sanitizeTerminalText(name);
  const compactArgs = formatCompactArgs(name, args);

  if (!caps.colorEnabled) {
    return `[tool] ${safeName}(${compactArgs})\n`;
  }

  const styles = createTerminalStyles(true);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  return `  ${styles.brand(sym.call)} ${safeName} ${styles.muted(compactArgs)}\n`;
}

/** Formats a tool execution result with sanitized preview capped at 120 chars. */
export function formatToolResult(
  name: string,
  result: ToolResult,
  caps: TerminalCapabilities,
): string {
  const safeName = sanitizeTerminalText(name);
  const statusWord = result.ok ? 'ok' : 'error';
  const truncatedText = result.truncated ? ' (truncated)' : '';
  const preview = truncateInline(
    sanitizeTerminalText(result.output),
    TOOL_OUTPUT_PREVIEW_MAX_CHARS,
  );
  const previewSuffix = preview.length > 0 ? `: ${preview}` : '';

  if (!caps.colorEnabled) {
    return `[tool] ${safeName} -> ${statusWord}${truncatedText}${previewSuffix}\n`;
  }

  const styles = createTerminalStyles(true);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  const icon = result.ok ? styles.ok(sym.ok) : styles.danger(sym.error);
  const statusStyled = result.ok ? styles.ok('ok') : styles.danger('error');
  const truncatedStyled = result.truncated ? styles.warn(' (truncated)') : '';
  const previewStyled =
    preview.length > 0 ? `: ${styles.muted(preview)}` : '';

  return `  ${icon} ${safeName} -> ${statusStyled}${truncatedStyled}${previewStyled}\n`;
}

/**
 * Formats an open-right danger confirmation card before mutating/executing tools.
 * - `write_file`: displays sanitized `path` and line/byte summary only.
 * - `edit_file`: displays sanitized `path`, line delta, `replaceAll` warning, and bounded sanitized mini-diff.
 * - `run_command`: renders the complete sanitized command wrapped cleanly to `columns`.
 * - `web_search`: renders the complete sanitized query wrapped cleanly to `columns`.
 * - `web_fetch`: renders the complete sanitized URL wrapped cleanly to `columns` (and `maxChars` if provided).
 */
export function formatConfirmCard(
  toolName: string,
  args: Record<string, unknown>,
  caps: TerminalCapabilities,
): string {
  const safeToolName = sanitizeTerminalText(toolName);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  const styles = createTerminalStyles(caps.colorEnabled);
  const bodyLines: string[] = [];

  if (toolName === 'write_file') {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const rawContent = typeof args.content === 'string' ? args.content : '';
    const safePath = sanitizeTerminalText(rawPath);
    const { lines, bytes } = summarizeTextContent(rawContent);
    bodyLines.push(`path:    ${safePath}`);
    bodyLines.push(`content: ${lines} lines (${bytes} bytes)`);
  } else if (
    toolName === 'edit_file' &&
    typeof args.target === 'string' &&
    typeof args.replacement === 'string'
  ) {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const safePath = sanitizeTerminalText(rawPath);
    const removedLines = summarizeTextContent(args.target).lines;
    const addedLines = summarizeTextContent(args.replacement).lines;
    const indentPrefixWidth = caps.colorEnabled ? 4 : 2;
    const maxBodyWidth = Math.max(20, caps.columns - indentPrefixWidth);

    bodyLines.push(`path:    ${safePath}`);
    bodyLines.push(`diff: -${removedLines} / +${addedLines} lines`);
    if (args.replaceAll === true) {
      bodyLines.push(
        styles.warn(
          'mode: replaceAll (ALL occurrences in file — count unknown before execution)',
        ),
      );
    }
    appendEditDiffSide(
      bodyLines,
      args.target,
      '- ',
      maxBodyWidth,
      styles.danger,
      styles.warn,
    );
    appendEditDiffSide(
      bodyLines,
      args.replacement,
      '+ ',
      maxBodyWidth,
      styles.ok,
      styles.warn,
    );
  } else if (toolName === 'run_command') {
    const rawCommand = typeof args.command === 'string' ? args.command : '';
    appendWrappedField(bodyLines, COMMAND_LABEL, rawCommand, caps);

    if (typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)) {
      bodyLines.push(`timeout: ${args.timeoutMs}ms`);
    }
  } else if (toolName === 'web_search' && typeof args.query === 'string') {
    appendWrappedField(bodyLines, QUERY_LABEL, args.query, caps);
  } else if (toolName === 'web_fetch' && typeof args.url === 'string') {
    appendWrappedField(bodyLines, URL_LABEL, args.url, caps);

    if (typeof args.maxChars === 'number' && Number.isFinite(args.maxChars)) {
      bodyLines.push(`maxChars: ${args.maxChars}`);
    }
  } else {
    bodyLines.push(`args:    ${formatCompactArgs(toolName, args)}`);
  }

  if (!caps.colorEnabled) {
    const lines = [
      `${sym.bar} ${sym.warn} CONFIRM: ${safeToolName}`,
      ...bodyLines.map((line) => `${sym.bar} ${line}`),
    ];
    return `${lines.join('\n')}\n`;
  }

  const bar = styles.danger(sym.bar);
  const lines = [
    `  ${bar} ${styles.danger(`${sym.warn} CONFIRM: ${safeToolName}`)}`,
    ...bodyLines.map((line) => `  ${bar} ${line}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** Formats the interactive confirmation prompt line. */
export function formatConfirmPrompt(
  toolName: string,
  caps: TerminalCapabilities,
): string {
  const safeToolName = sanitizeTerminalText(toolName);
  if (!caps.colorEnabled) {
    return `[confirm] Approve ${safeToolName}? [y/N]: `;
  }
  const styles = createTerminalStyles(true);
  return `  ${styles.danger(`Approve ${safeToolName}? [y/N]: `)}`;
}

function formatStopStatus(
  stopReason: TurnFooterParams['stopReason'],
): string | undefined {
  switch (stopReason) {
    case 'completed':
      return undefined;
    case 'aborted':
      return 'cancelled';
    case 'max_steps':
    case 'token_budget':
      return `stopped: ${stopReason}`;
  }
}

/** Formats the per-turn token, step, and abnormal stop-reason footer. */
export function formatTurnFooter(
  params: TurnFooterParams,
  caps: TerminalCapabilities,
): string {
  const percent =
    params.budget > 0
      ? Math.round((params.sessionTotal / params.budget) * 100)
      : 0;
  const stopStatus = formatStopStatus(params.stopReason);

  if (!caps.colorEnabled) {
    const stopSuffix = stopStatus !== undefined ? ` | ${stopStatus}` : '';
    return `[tokens: in=${params.turnUsage.promptTokens}, out=${params.turnUsage.candidatesTokens}, session=${params.sessionTotal} / ${params.budget} (${percent}%) | steps: ${params.steps}/${params.maxSteps}${stopSuffix}]\n`;
  }

  const styles = createTerminalStyles(true);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  const sep = caps.unicodeEnabled ? ' · ' : ' | ';
  const inStr = params.turnUsage.promptTokens.toLocaleString('en-US');
  const outStr = params.turnUsage.candidatesTokens.toLocaleString('en-US');
  const totalStr = params.sessionTotal.toLocaleString('en-US');
  const budgetStr = params.budget.toLocaleString('en-US');

  const sessionText = `${totalStr}/${budgetStr} (${percent}%)`;
  let sessionStyled: string;
  if (percent >= 100) {
    sessionStyled = styles.danger(sessionText);
  } else if (percent >= 80) {
    sessionStyled = styles.warn(sessionText);
  } else {
    sessionStyled = styles.muted(sessionText);
  }

  const stopPrefix =
    stopStatus !== undefined
      ? `${styles.warn(`${sym.warn} ${stopStatus}`)}${styles.muted(sep)}`
      : '';

  const rule = styles.muted(sym.rule.repeat(2));
  const stats = styles.muted(
    `steps: ${params.steps}/${params.maxSteps}${sep}in ${inStr}${sep}out ${outStr}${sep}session `,
  );

  return `${rule} ${stopPrefix}${stats}${sessionStyled}\n`;
}

/** Formats an error message with sanitization and optional TTY styling. */
export function formatError(
  message: string,
  caps: TerminalCapabilities,
): string {
  const safeMessage = sanitizeTerminalText(message, { preserveNewlines: true });
  if (!caps.colorEnabled) {
    return `Error: ${safeMessage}\n`;
  }
  const styles = createTerminalStyles(true);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  return `${styles.danger(`${sym.error} Error:`)} ${safeMessage}\n`;
}

/** Formats a local error hint for unknown `/...` slash commands. */
export function formatUnknownCommand(
  command: string,
  suggestion: string | undefined,
  caps: TerminalCapabilities,
): string {
  const safeCommand = sanitizeTerminalText(command);
  const safeSuggestion = suggestion
    ? sanitizeTerminalText(suggestion)
    : undefined;
  const suggestionPart = safeSuggestion ? ` Try: ${safeSuggestion}` : '';
  const body = `Unknown command "${safeCommand}".${suggestionPart} (type /help, or prefix with a space for a literal prompt)`;

  const sym = getTerminalSymbols(caps.unicodeEnabled);
  if (!caps.colorEnabled) {
    return `${sym.error} ${body}\n`;
  }
  const styles = createTerminalStyles(true);
  return `${styles.danger(sym.error)} ${body}\n`;
}
