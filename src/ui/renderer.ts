import path from 'node:path';
import type { TokenUsage, ToolResult } from '../types.js';
import {
  createTerminalStyles,
  getTerminalSymbols,
  sanitizeTerminalText,
  type TerminalCapabilities,
} from './terminal.js';

const COMPACT_ARGS_MAX_CHARS = 120;
const TOOL_OUTPUT_PREVIEW_MAX_CHARS = 120;
const COMMAND_LABEL = 'command: ';

export interface StartupBannerParams {
  version: string;
  model: string;
  workspaceRoot: string;
  tokenBudget: number;
}

export interface TurnFooterParams {
  steps: number;
  maxSteps: number;
  stopReason: 'completed' | 'max_steps' | 'token_budget';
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

/** Formats the interactive REPL prompt. */
export function formatPrompt(caps: TerminalCapabilities): string {
  const styles = createTerminalStyles(caps.colorEnabled);
  return `${styles.brand('takt>')} `;
}

/** Formats the startup banner using open-right left-bar styling or plain text. */
export function formatStartupBanner(
  params: StartupBannerParams,
  caps: TerminalCapabilities,
): string {
  const version = sanitizeTerminalText(params.version);
  const model = sanitizeTerminalText(params.model);
  const workspaceName = sanitizeTerminalText(
    path.basename(params.workspaceRoot) || params.workspaceRoot,
  );
  const budgetFormatted = params.tokenBudget.toLocaleString('en-US');

  if (!caps.colorEnabled) {
    return `Takt v${version} (model: ${model}, workspace: ${workspaceName}, budget: ${budgetFormatted} tokens). Type /help or /exit.\n`;
  }

  const styles = createTerminalStyles(true);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  const sep = caps.unicodeEnabled ? ' · ' : ' | ';
  const bar = styles.muted(sym.bar);

  return [
    `${bar} ${styles.brand(`Takt v${version}`)}`,
    `${bar} ${styles.muted(`model: ${model}${sep}workspace: ${workspaceName}${sep}budget: ${budgetFormatted} tok`)}`,
    `${bar} ${styles.muted(`/help commands${sep}/usage tokens${sep}/clear reset${sep}/exit quit`)}`,
    '',
  ].join('\n');
}

/** Formats a tool call preview, redacting `write_file.content` to line/byte counts. */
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
 * - `run_command`: renders the complete sanitized command wrapped cleanly to `columns`.
 */
export function formatConfirmCard(
  toolName: string,
  args: Record<string, unknown>,
  caps: TerminalCapabilities,
): string {
  const safeToolName = sanitizeTerminalText(toolName);
  const sym = getTerminalSymbols(caps.unicodeEnabled);
  const bodyLines: string[] = [];

  if (toolName === 'write_file') {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const rawContent = typeof args.content === 'string' ? args.content : '';
    const safePath = sanitizeTerminalText(rawPath);
    const { lines, bytes } = summarizeTextContent(rawContent);
    bodyLines.push(`path:    ${safePath}`);
    bodyLines.push(`content: ${lines} lines (${bytes} bytes)`);
  } else if (toolName === 'run_command') {
    const rawCommand = typeof args.command === 'string' ? args.command : '';
    const sanitizedCommand = sanitizeTerminalText(rawCommand, {
      preserveNewlines: true,
    });
    const indentPrefixWidth = caps.colorEnabled ? 4 : 2;
    const maxLineWidth = Math.max(
      20,
      caps.columns - indentPrefixWidth - COMMAND_LABEL.length,
    );
    const continuationIndent = ' '.repeat(COMMAND_LABEL.length);

    let isFirst = true;
    for (const logicalLine of sanitizedCommand.split('\n')) {
      for (const wrapped of wrapLine(logicalLine, maxLineWidth)) {
        const prefix = isFirst ? COMMAND_LABEL : continuationIndent;
        bodyLines.push(`${prefix}${wrapped}`);
        isFirst = false;
      }
    }

    if (typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)) {
      bodyLines.push(`timeout: ${args.timeoutMs}ms`);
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

  const styles = createTerminalStyles(true);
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

/** Formats the per-turn token, step, and abnormal stop-reason footer. */
export function formatTurnFooter(
  params: TurnFooterParams,
  caps: TerminalCapabilities,
): string {
  const percent =
    params.budget > 0
      ? Math.round((params.sessionTotal / params.budget) * 100)
      : 0;

  if (!caps.colorEnabled) {
    const stopSuffix =
      params.stopReason !== 'completed'
        ? ` | stopped: ${params.stopReason}`
        : '';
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
    params.stopReason !== 'completed'
      ? `${styles.warn(`${sym.warn} stopped: ${params.stopReason}`)}${styles.muted(sep)}`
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
