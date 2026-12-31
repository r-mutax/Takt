import type { ExecutionMode, PresetSource, TokenUsage } from '../../../src/core-api.js';

/** Maximum character length accepted for a trimmed user prompt from the Webview. */
export const MAX_USER_MESSAGE_CHARS = 32_000;

const MAX_REQUEST_ID_CHARS = 128;
const MAX_PRESET_NAME_CHARS = 128;
const PRESET_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

/** Single-flight execution state of a Takt VS Code session. */
export type ActiveOperation = 'idle' | 'turn' | 'compact' | 'cancelling';

/** Reason why a VS Code workspace cannot be used by Takt. */
export type WorkspaceBlockReason =
  | 'untrusted'
  | 'empty'
  | 'virtual_uri'
  | 'invalid_path';

/** Workspace availability state exposed to the Webview (never includes sensitive data). */
export type WorkspaceViewState =
  | {
      ok: true;
      workspaceName: string;
      isMultiRoot: boolean;
    }
  | {
      ok: false;
      reason: WorkspaceBlockReason;
      message: string;
    };

/** Preset entry surfaced to the Webview read-only selector. */
export interface PresetOption {
  name: string;
  source: PresetSource;
}

/** Token usage summary synchronized to the Webview header and status bar. */
export interface TokenSnapshot {
  used: number;
  budget: number;
  percent: number;
  remaining: number;
  isOverBudget: boolean;
}

/** Current LLM/compaction progress indicator while an operation is active. */
export interface StepStatus {
  step: number;
  maxSteps: number;
  phase: 'llm' | 'compact';
}

/** Status bar state snapshot emitted by TaktSessionController. */
export interface StatusBarSnapshot {
  usedTokens: number;
  tokenBudget: number;
  usagePercent: number;
  mode: ExecutionMode;
  activeOperation: ActiveOperation;
  workspaceTrusted: boolean;
  hasWorkspace: boolean;
  hasApiKey: boolean;
}

/** Structured, API-key-redacted confirmation preview for danger cards. */
export type ConfirmationPreview =
  | {
      kind: 'write_file';
      path: string;
      lineCount: number;
      byteCount: number;
    }
  | {
      kind: 'edit_file';
      path: string;
      replaceAll: boolean;
      targetLines: readonly string[];
      targetTotalLines: number;
      targetTruncated: boolean;
      replacementLines: readonly string[];
      replacementTotalLines: number;
      replacementTruncated: boolean;
    }
  | {
      kind: 'run_command';
      command: string;
      timeoutMs?: number;
    }
  | {
      kind: 'web_search';
      query: string;
    }
  | {
      kind: 'web_fetch';
      url: string;
      maxChars?: number;
    }
  | {
      kind: 'generic';
      summary: string;
    };

/** Live confirmation request preserved across Webview hide/reveal cycles. */
export interface PendingConfirmationView {
  requestId: string;
  toolName: string;
  preview: ConfirmationPreview;
  createdAt: number;
}

/** Chat timeline item rendered in the Sidebar Webview. */
export type TimelineItem =
  | {
      id: string;
      kind: 'user';
      text: string;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'assistant';
      text: string;
      steps: number;
      maxSteps: number;
      stopReason: 'completed' | 'max_steps' | 'token_budget' | 'aborted';
      turnUsage: TokenUsage;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'tool_call';
      toolName: string;
      summary: string;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'tool_result';
      toolName: string;
      ok: boolean;
      output: string;
      truncated: boolean;
      timestamp: number;
    }
  | {
      id: string;
      kind: 'notice';
      level: 'info' | 'warning' | 'error';
      text: string;
      timestamp: number;
    };

/** Complete UI state snapshot sent on Webview ready/reveal and major transitions. */
export interface SessionStateSnapshot {
  sessionEpoch: number;
  activeOperation: ActiveOperation;
  workspace: WorkspaceViewState;
  hasApiKey: boolean;
  model: string;
  mode: ExecutionMode;
  preset: string;
  availablePresets: readonly PresetOption[];
  tokenUsage: TokenSnapshot;
  stepStatus?: StepStatus;
  timeline: readonly TimelineItem[];
  pendingConfirmations: readonly PendingConfirmationView[];
  lastError?: string;
}

/** Strict discriminated union of messages accepted from the Sidebar Webview. */
export type WebviewToHostMessage =
  | { type: 'send_message'; text: string }
  | { type: 'confirm_response'; requestId: string; approved: boolean }
  | { type: 'set_mode'; mode: ExecutionMode }
  | { type: 'set_preset'; preset: string }
  | { type: 'compact' }
  | { type: 'clear' }
  | { type: 'cancel' }
  | { type: 'ready' };

/** Strict discriminated union of messages sent from the Extension Host to the Webview. */
export type HostToWebviewMessage =
  | { type: 'state_snapshot'; state: SessionStateSnapshot }
  | { type: 'timeline_append'; sessionEpoch: number; item: TimelineItem }
  | {
      type: 'status_update';
      sessionEpoch: number;
      activeOperation: ActiveOperation;
      tokenUsage: TokenSnapshot;
      stepStatus?: StepStatus;
    }
  | {
      type: 'confirm_request';
      sessionEpoch: number;
      confirmation: PendingConfirmationView;
    }
  | {
      type: 'confirm_resolved';
      sessionEpoch: number;
      requestId: string;
      approved: boolean;
    }
  | { type: 'error'; sessionEpoch: number; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Runtime type guard for ExecutionMode. */
export function isExecutionMode(value: unknown): value is ExecutionMode {
  return value === 'default' || value === 'no-exec' || value === 'readonly';
}

/** Runtime type guard for safe preset names matching Takt's preset naming rules. */
export function isValidPresetIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  if (value.length === 0 || value.length > MAX_PRESET_NAME_CHARS) {
    return false;
  }
  return (
    PRESET_NAME_PATTERN.test(value) &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('..')
  );
}

/**
 * Strictly validates an untrusted message received from the Webview.
 * Returns a typed WebviewToHostMessage or `undefined` if malformed.
 */
export function parseWebviewMessage(
  raw: unknown,
): WebviewToHostMessage | undefined {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return undefined;
  }

  switch (raw.type) {
    case 'send_message': {
      if (typeof raw.text !== 'string') {
        return undefined;
      }
      const text = raw.text.trim();
      if (text.length === 0 || text.length > MAX_USER_MESSAGE_CHARS) {
        return undefined;
      }
      return { type: 'send_message', text };
    }

    case 'confirm_response': {
      if (
        typeof raw.requestId !== 'string' ||
        typeof raw.approved !== 'boolean'
      ) {
        return undefined;
      }
      const requestId = raw.requestId.trim();
      if (
        requestId.length === 0 ||
        requestId.length > MAX_REQUEST_ID_CHARS ||
        requestId !== raw.requestId
      ) {
        return undefined;
      }
      return {
        type: 'confirm_response',
        requestId,
        approved: raw.approved,
      };
    }

    case 'set_mode': {
      if (!isExecutionMode(raw.mode)) {
        return undefined;
      }
      return { type: 'set_mode', mode: raw.mode };
    }

    case 'set_preset': {
      if (!isValidPresetIdentifier(raw.preset)) {
        return undefined;
      }
      return { type: 'set_preset', preset: raw.preset };
    }

    case 'compact':
      return { type: 'compact' };

    case 'clear':
      return { type: 'clear' };

    case 'cancel':
      return { type: 'cancel' };

    case 'ready':
      return { type: 'ready' };

    default:
      return undefined;
  }
}
