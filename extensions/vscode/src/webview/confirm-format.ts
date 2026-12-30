import type { PendingConfirmationView } from '../protocol.js';

const MAX_DIFF_SIDE_LINES = 10;
const MAX_DIFF_LINE_CHARS = 240;
const CONTROL_EXCEPT_TAB_LF_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
const ALL_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/g;

export interface ConfirmCardDetailRow {
  readonly label: string;
  readonly value: string;
  readonly monospace?: boolean;
}

export interface ConfirmDiffLine {
  readonly kind: 'removed' | 'added' | 'meta';
  readonly prefix: '-' | '+' | '...';
  readonly text: string;
}

export interface ConfirmCardCodeBlock {
  readonly label: string;
  readonly text: string;
}

export interface ConfirmCardViewModel {
  readonly requestId: string;
  readonly toolName: string;
  readonly title: string;
  readonly badge: string;
  readonly warnings: readonly string[];
  readonly details: readonly ConfirmCardDetailRow[];
  readonly diffLines: readonly ConfirmDiffLine[];
  readonly codeBlock?: ConfirmCardCodeBlock;
}

function sanitizeInline(text: string): string {
  return text.replace(/\r\n?|\n/g, ' ').replace(ALL_CONTROL_RE, '');
}

function sanitizeMultiline(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(CONTROL_EXCEPT_TAB_LF_RE, '');
}

function truncateLine(line: string, maxChars: number): {
  text: string;
  truncated: boolean;
} {
  if (line.length <= maxChars) {
    return { text: line, truncated: false };
  }
  return {
    text: `${line.slice(0, Math.max(0, maxChars - 3))}...`,
    truncated: true,
  };
}

function formatLineCount(count: number): string {
  return `${count} ${count === 1 ? 'line' : 'lines'}`;
}

function formatByteCount(count: number): string {
  return `${count} ${count === 1 ? 'byte' : 'bytes'}`;
}

function appendDiffSide(
  target: ConfirmDiffLine[],
  lines: readonly string[],
  totalLines: number,
  alreadyTruncated: boolean,
  kind: 'removed' | 'added',
  prefix: '-' | '+',
): void {
  const shownCount = Math.min(lines.length, MAX_DIFF_SIDE_LINES);
  let wasTruncated = alreadyTruncated || lines.length > MAX_DIFF_SIDE_LINES;

  for (let i = 0; i < shownCount; i += 1) {
    const clean = sanitizeInline(lines[i] ?? '');
    const bounded = truncateLine(clean, MAX_DIFF_LINE_CHARS);
    if (bounded.truncated) {
      wasTruncated = true;
    }
    target.push({
      kind,
      prefix,
      text: bounded.text,
    });
  }

  if (wasTruncated) {
    const hiddenLines = Math.max(0, totalLines - shownCount);
    const label = kind === 'removed' ? 'removed' : 'added';
    const detail =
      hiddenLines > 0
        ? `${hiddenLines} more ${label} ${hiddenLines === 1 ? 'line' : 'lines'} omitted (${formatLineCount(totalLines)} total)`
        : `preview truncated (${formatLineCount(totalLines)} total)`;
    target.push({
      kind: 'meta',
      prefix: '...',
      text: detail,
    });
  }
}

/**
 * Formats a PendingConfirmationView into a structured, XSS-safe view model.
 * - `web_search`: preserves the complete sanitized query (never truncated)
 * - `web_fetch`: preserves the complete sanitized URL (never truncated)
 * - `run_command`: preserves the complete sanitized command (never truncated)
 * - `edit_file`: bounded target/replacement diff lines, total line counts, and `replaceAll` warning
 * - `write_file`: path + UTF-8 line/byte summary (never dumps raw file content)
 */
export function formatConfirmationCard(
  confirmation: PendingConfirmationView,
): ConfirmCardViewModel {
  const { requestId, toolName, preview } = confirmation;

  switch (preview.kind) {
    case 'web_search':
      return {
        requestId,
        toolName,
        title: 'Confirm Web Search',
        badge: 'web_search',
        warnings: [],
        details: [
          {
            label: 'Query',
            value: sanitizeInline(preview.query),
            monospace: false,
          },
        ],
        diffLines: [],
      };

    case 'web_fetch': {
      const details: ConfirmCardDetailRow[] = [
        {
          label: 'URL',
          value: sanitizeInline(preview.url),
          monospace: true,
        },
      ];
      if (preview.maxChars !== undefined) {
        details.push({
          label: 'Max chars',
          value: String(preview.maxChars),
          monospace: true,
        });
      }
      return {
        requestId,
        toolName,
        title: 'Confirm Web Fetch',
        badge: 'web_fetch',
        warnings: [],
        details,
        diffLines: [],
      };
    }

    case 'run_command': {
      const details: ConfirmCardDetailRow[] = [];
      if (preview.timeoutMs !== undefined) {
        details.push({
          label: 'Timeout',
          value: `${preview.timeoutMs} ms`,
          monospace: true,
        });
      }
      return {
        requestId,
        toolName,
        title: 'Confirm Command Execution',
        badge: 'run_command',
        warnings: [],
        details,
        diffLines: [],
        codeBlock: {
          label: 'Command',
          text: sanitizeMultiline(preview.command),
        },
      };
    }

    case 'edit_file': {
      const warnings: string[] = [];
      if (preview.replaceAll) {
        warnings.push(
          'replaceAll is enabled: all matching occurrences in the file will be replaced.',
        );
      }

      const diffLines: ConfirmDiffLine[] = [];
      appendDiffSide(
        diffLines,
        preview.targetLines,
        preview.targetTotalLines,
        preview.targetTruncated,
        'removed',
        '-',
      );
      appendDiffSide(
        diffLines,
        preview.replacementLines,
        preview.replacementTotalLines,
        preview.replacementTruncated,
        'added',
        '+',
      );

      return {
        requestId,
        toolName,
        title: 'Confirm File Edit',
        badge: 'edit_file',
        warnings,
        details: [
          {
            label: 'Path',
            value: sanitizeInline(preview.path),
            monospace: true,
          },
          {
            label: 'Line counts',
            value: `-${formatLineCount(preview.targetTotalLines)} / +${formatLineCount(preview.replacementTotalLines)}`,
            monospace: true,
          },
        ],
        diffLines,
      };
    }

    case 'write_file':
      return {
        requestId,
        toolName,
        title: 'Confirm File Write',
        badge: 'write_file',
        warnings: [],
        details: [
          {
            label: 'Path',
            value: sanitizeInline(preview.path),
            monospace: true,
          },
          {
            label: 'Summary',
            value: `${formatLineCount(preview.lineCount)}, ${formatByteCount(preview.byteCount)}`,
            monospace: true,
          },
        ],
        diffLines: [],
      };

    case 'generic':
      return {
        requestId,
        toolName,
        title: `Confirm ${sanitizeInline(toolName)}`,
        badge: sanitizeInline(toolName),
        warnings: [],
        details: [
          {
            label: 'Details',
            value: sanitizeInline(preview.summary),
            monospace: true,
          },
        ],
        diffLines: [],
      };
  }
}
