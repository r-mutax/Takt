import crypto from 'node:crypto';
import {
  AgentLoop,
  GeminiLlmClient,
  GeminiWebSearchClient,
  TokenTracker,
  ToolRegistry,
  composeSystemInstruction,
  createDefaultTools,
  createLoadSkillTool,
  createNodeWebFetchTransport,
  createWebFetchTool,
  createWebSearchTool,
  discoverAgentContext,
  listPresets,
  resolveHomeDir,
  resolvePreset,
  type DiscoveredContext,
  type DiscoveredSkill,
  type ExecutionMode,
  type LlmClient,
  type LlmGenerateParams,
  type LlmResponse,
  type ToolResult,
  type WebFetchTransport,
  type WebSearchClient,
} from '../../../src/core-api.js';
import {
  isExecutionMode,
  isValidPresetIdentifier,
  parseWebviewMessage,
  type ActiveOperation,
  type ConfirmationPreview,
  type HostToWebviewMessage,
  type PendingConfirmationView,
  type PresetOption,
  type SessionStateSnapshot,
  type StatusBarSnapshot,
  type StepStatus,
  type TimelineItem,
  type TokenSnapshot,
  type WebviewToHostMessage,
  type WorkspaceViewState,
} from './protocol.js';
import {
  evaluateWorkspace,
  type WorkspaceGuardInput,
  type WorkspaceGuardResult,
} from './workspace-guard.js';

export const DEFAULT_VSCODE_MODEL = 'gemini-2.5-flash';
export const DEFAULT_VSCODE_MODE: ExecutionMode = 'default';
export const DEFAULT_VSCODE_PRESET = 'default';
export const DEFAULT_VSCODE_TOKEN_BUDGET = 50_000;
export const DEFAULT_VSCODE_MAX_STEPS = 10;
export const DEFAULT_VSCODE_MAX_OUTPUT_CHARS = 8_000;

const MAX_EDIT_PREVIEW_LINES = 10;
const MAX_EDIT_PREVIEW_LINE_CHARS = 240;
const MAX_TOOL_CALL_SUMMARY_CHARS = 180;
const MAX_TOOL_RESULT_DISPLAY_CHARS = 2_000;
const MAX_GENERIC_PREVIEW_CHARS = 240;
const MAX_TIMELINE_ITEMS = 200;

const ANSI_OSC_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const ANSI_CSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_SINGLE_RE = /\u001b[@-_]/g;
const CONTROL_EXCEPT_TAB_LF_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
const ALL_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/g;

/** Secret storage abstraction backed by vscode.SecretStorage in production. */
export interface SecretStorePort {
  getApiKey(): Promise<string | undefined>;
}

/** UI port abstraction for posting Webview messages and updating the status bar. */
export interface HostUiPort {
  postMessage(message: HostToWebviewMessage): void;
  updateStatusBar(snapshot: StatusBarSnapshot): void;
}

/** Resolved session settings derived from VS Code configuration. */
export interface SessionSettings {
  model: string;
  mode: ExecutionMode;
  preset: string;
  tokenBudget: number;
  maxSteps: number;
  maxOutputChars: number;
  noContext: boolean;
  enableWebSearch: boolean;
  enableWebFetch: boolean;
}

/** Parameters passed to injectable LLM and web search client factories. */
export interface ClientFactoryParams {
  apiKey: string;
  model: string;
}

/** Dependency-injected options for TaktSessionController (zero vscode imports). */
export interface SessionControllerOptions {
  secrets: SecretStorePort;
  ui: HostUiPort;
  workspace: WorkspaceGuardInput;
  settings?: Partial<SessionSettings>;
  /**
   * Optional explicit home directory for `.agents/` discovery.
   * Pass `""` in unit tests for 100% hermeticity (disables host `$HOME` discovery).
   */
  explicitHomeDir?: string;
  env?: NodeJS.ProcessEnv;
  createLlmClient?: (params: ClientFactoryParams) => LlmClient;
  createWebSearchClient?: (params: ClientFactoryParams) => WebSearchClient;
  createWebFetchTransport?: () => WebFetchTransport;
  now?: () => number;
  createId?: () => string;
}

/** Outcome returned by updateSettings(). */
export interface UpdateSettingsResult {
  applied: boolean;
  rebuilt: boolean;
  reason?: 'busy' | 'disposed' | 'invalid_preset';
}

interface PendingConfirmationEntry {
  view: PendingConfirmationView;
  epoch: number;
  resolve: (approved: boolean) => void;
}

interface SessionRuntime {
  readonly workspaceRoot: string;
  readonly loop: AgentLoop;
  readonly tracker: TokenTracker;
  readonly registry: ToolRegistry;
  readonly skills: ReadonlyMap<string, DiscoveredSkill>;
  readonly apiKey: string;
  activeFlightEpoch: number | undefined;
}

class CancelledEpochError extends Error {
  constructor() {
    super('Operation cancelled.');
    this.name = 'CancelledEpochError';
  }
}

function sanitizeText(text: string, preserveNewlines: boolean): string {
  const withoutAnsi = text
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_SINGLE_RE, '');

  if (preserveNewlines) {
    return withoutAnsi
      .replace(/\r\n?/g, '\n')
      .replace(CONTROL_EXCEPT_TAB_LF_RE, '');
  }

  return withoutAnsi
    .replace(/\r\n?|\n/g, ' ')
    .replace(ALL_CONTROL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function redactSecret(text: string, secret: string): string {
  if (!secret) {
    return text;
  }
  return text.split(secret).join('[REDACTED]');
}

function sanitizeAndRedact(
  text: string,
  secret: string,
  preserveNewlines = false,
): string {
  return redactSecret(sanitizeText(text, preserveNewlines), secret);
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars <= 3) {
    return text.slice(0, Math.max(0, maxChars));
  }
  return `${text.slice(0, maxChars - 3)}...`;
}

function summarizeLinesAndBytes(content: string): {
  lineCount: number;
  byteCount: number;
} {
  const byteCount = Buffer.byteLength(content, 'utf8');
  const lineCount =
    content.length === 0 ? 0 : content.split(/\r\n|\r|\n/).length;
  return { lineCount, byteCount };
}

function buildBoundedDiffSide(
  rawText: string,
  secret: string,
): {
  lines: string[];
  totalLines: number;
  truncated: boolean;
} {
  if (rawText.length === 0) {
    return { lines: [], totalLines: 0, truncated: false };
  }

  const clean = sanitizeAndRedact(rawText, secret, true);
  const allLines = clean.split('\n');
  let truncated = allLines.length > MAX_EDIT_PREVIEW_LINES;
  const shown = allLines.slice(0, MAX_EDIT_PREVIEW_LINES).map((line) => {
    if (line.length > MAX_EDIT_PREVIEW_LINE_CHARS) {
      truncated = true;
      return truncateText(line, MAX_EDIT_PREVIEW_LINE_CHARS);
    }
    return line;
  });

  return {
    lines: shown,
    totalLines: allLines.length,
    truncated,
  };
}

function safeSerializeArgs(
  toolName: string,
  args: Record<string, unknown>,
  secret: string,
  maxChars: number,
): string {
  const redacted: Record<string, unknown> = { ...args };
  if (toolName === 'write_file' && typeof args.content === 'string') {
    const { lineCount, byteCount } = summarizeLinesAndBytes(args.content);
    redacted.content = `<${lineCount} lines, ${byteCount} bytes>`;
  } else if (toolName === 'edit_file') {
    if (typeof args.target === 'string') {
      const { lineCount, byteCount } = summarizeLinesAndBytes(args.target);
      redacted.target = `<${lineCount} lines, ${byteCount} bytes>`;
    }
    if (typeof args.replacement === 'string') {
      const { lineCount, byteCount } = summarizeLinesAndBytes(args.replacement);
      redacted.replacement = `<${lineCount} lines, ${byteCount} bytes>`;
    }
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(redacted) ?? '{}';
  } catch {
    serialized = String(redacted);
  }
  return truncateText(sanitizeAndRedact(serialized, secret, false), maxChars);
}

/**
 * Builds a structured, API-key-redacted confirmation preview:
 * - `web_search`: complete sanitized query (never truncated)
 * - `web_fetch`: complete sanitized URL (never truncated)
 * - `run_command`: complete sanitized command (never truncated)
 * - `edit_file`: bounded target/replacement diff lines + total counts + replaceAll flag
 * - `write_file`: path + UTF-8 line/byte summary (never dumps content)
 */
export function buildConfirmationPreview(
  toolName: string,
  args: Record<string, unknown>,
  secretToRedact = '',
): ConfirmationPreview {
  if (toolName === 'write_file') {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const rawContent = typeof args.content === 'string' ? args.content : '';
    const { lineCount, byteCount } = summarizeLinesAndBytes(rawContent);
    return {
      kind: 'write_file',
      path: sanitizeAndRedact(rawPath, secretToRedact, false),
      lineCount,
      byteCount,
    };
  }

  if (
    toolName === 'edit_file' &&
    typeof args.target === 'string' &&
    typeof args.replacement === 'string'
  ) {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const targetSide = buildBoundedDiffSide(args.target, secretToRedact);
    const replacementSide = buildBoundedDiffSide(
      args.replacement,
      secretToRedact,
    );
    return {
      kind: 'edit_file',
      path: sanitizeAndRedact(rawPath, secretToRedact, false),
      replaceAll: args.replaceAll === true,
      targetLines: targetSide.lines,
      targetTotalLines: targetSide.totalLines,
      targetTruncated: targetSide.truncated,
      replacementLines: replacementSide.lines,
      replacementTotalLines: replacementSide.totalLines,
      replacementTruncated: replacementSide.truncated,
    };
  }

  if (toolName === 'run_command') {
    const rawCommand = typeof args.command === 'string' ? args.command : '';
    const timeoutMs =
      typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)
        ? Math.floor(args.timeoutMs)
        : undefined;
    return {
      kind: 'run_command',
      command: sanitizeAndRedact(rawCommand, secretToRedact, true),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
  }

  if (toolName === 'web_search' && typeof args.query === 'string') {
    return {
      kind: 'web_search',
      query: sanitizeAndRedact(args.query, secretToRedact, false),
    };
  }

  if (toolName === 'web_fetch' && typeof args.url === 'string') {
    const maxChars =
      typeof args.maxChars === 'number' && Number.isFinite(args.maxChars)
        ? Math.floor(args.maxChars)
        : undefined;
    return {
      kind: 'web_fetch',
      url: sanitizeAndRedact(args.url, secretToRedact, false),
      ...(maxChars !== undefined ? { maxChars } : {}),
    };
  }

  return {
    kind: 'generic',
    summary: safeSerializeArgs(
      toolName,
      args,
      secretToRedact,
      MAX_GENERIC_PREVIEW_CHARS,
    ),
  };
}

function normalizePositiveInt(
  value: number | undefined,
  fallback: number,
  min: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const floored = Math.floor(value);
  return floored >= min ? floored : fallback;
}

function normalizeSettings(partial?: Partial<SessionSettings>): SessionSettings {
  const model =
    typeof partial?.model === 'string' && partial.model.trim().length > 0
      ? partial.model.trim()
      : DEFAULT_VSCODE_MODEL;
  const mode: ExecutionMode = isExecutionMode(partial?.mode)
    ? partial.mode
    : DEFAULT_VSCODE_MODE;
  const preset =
    typeof partial?.preset === 'string' &&
    isValidPresetIdentifier(partial.preset.trim())
      ? partial.preset.trim()
      : DEFAULT_VSCODE_PRESET;

  return {
    model,
    mode,
    preset,
    tokenBudget: normalizePositiveInt(
      partial?.tokenBudget,
      DEFAULT_VSCODE_TOKEN_BUDGET,
      1_000,
    ),
    maxSteps: normalizePositiveInt(
      partial?.maxSteps,
      DEFAULT_VSCODE_MAX_STEPS,
      1,
    ),
    maxOutputChars: normalizePositiveInt(
      partial?.maxOutputChars,
      DEFAULT_VSCODE_MAX_OUTPUT_CHARS,
      500,
    ),
    noContext: partial?.noContext === true,
    enableWebSearch: partial?.enableWebSearch === true,
    enableWebFetch: partial?.enableWebFetch === true,
  };
}

/**
 * Pure DI Extension Host session controller (zero `vscode` imports).
 * Owns single-flight execution, monotonic session epochs, detached resets,
 * conditional tool registration, and hide-surviving confirmation lifecycles.
 */
export class TaktSessionController {
  private readonly secrets: SecretStorePort;
  private readonly ui: HostUiPort;
  private readonly explicitHomeDir: string | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly createLlmClient?: (params: ClientFactoryParams) => LlmClient;
  private readonly createWebSearchClient?: (
    params: ClientFactoryParams,
  ) => WebSearchClient;
  private readonly createWebFetchTransport?: () => WebFetchTransport;
  private readonly now: () => number;
  private readonly createId: () => string;

  private settings: SessionSettings;
  private workspaceState: WorkspaceGuardResult;
  private workspaceTrusted: boolean;
  private hasWorkspaceFolder: boolean;
  private hasApiKey = false;
  private activeApiKey = '';

  private sessionEpoch = 1;
  private activeOperation: ActiveOperation = 'idle';
  private nextFlightId = 0;
  private activeFlightId: number | undefined;
  private cancellingFlightId: number | undefined;
  private stepStatus: StepStatus | undefined;
  private lastError: string | undefined;
  private disposed = false;
  private runtimeStale = false;

  private tracker: TokenTracker;
  private runtime: SessionRuntime | undefined;
  private timeline: TimelineItem[] = [];
  private readonly pendingConfirmations = new Map<
    string,
    PendingConfirmationEntry
  >();

  constructor(options: SessionControllerOptions) {
    this.secrets = options.secrets;
    this.ui = options.ui;
    this.explicitHomeDir = options.explicitHomeDir;
    this.env = options.env ?? process.env;
    this.createLlmClient = options.createLlmClient;
    this.createWebSearchClient = options.createWebSearchClient;
    this.createWebFetchTransport = options.createWebFetchTransport;
    this.now = options.now ?? (() => Date.now());
    this.createId = options.createId ?? (() => crypto.randomUUID());

    this.settings = normalizeSettings(options.settings);
    this.workspaceTrusted = options.workspace.isTrusted;
    this.hasWorkspaceFolder = options.workspace.folders.length > 0;
    this.workspaceState = evaluateWorkspace(options.workspace);
    this.tracker = new TokenTracker(this.settings.tokenBudget);
  }

  /** Monotonically increasing session epoch; incremented on cancel, clear, rebuild, and workspace reset. */
  get epoch(): number {
    return this.sessionEpoch;
  }

  /** Current single-flight operation state. */
  get operation(): ActiveOperation {
    return this.activeOperation;
  }

  /** Current TokenTracker instance (replaced with a fresh instance on clear/reset/rebuild). */
  get tokenTracker(): TokenTracker {
    return this.tracker;
  }

  /** Current AgentLoop instance if initialized (replaced with a fresh instance on clear/reset/rebuild). */
  get agentLoop(): AgentLoop | undefined {
    return this.runtime?.loop;
  }

  /** Names of tools currently registered in the active ToolRegistry, if built. */
  get registeredToolNames(): readonly string[] {
    if (!this.runtime) {
      return [];
    }
    return this.runtime.registry.getDefinitions().map((def) => def.name);
  }

  /** Initializes API key presence state and emits initial snapshot + status bar. */
  async initialize(): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.refreshApiKeyStatus();
    this.emitStateSnapshot();
    this.emitStatusBar();
  }

  /** Refreshes API key presence after SecretStorage changes without exposing the secret. */
  async notifyApiKeyChanged(): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.refreshApiKeyStatus();
    if (this.activeOperation === 'idle') {
      this.runtime = undefined;
      this.runtimeStale = false;
    } else {
      this.runtimeStale = true;
    }
    this.emitStateSnapshot();
    this.emitStatusBar();
  }

  /** Produces a complete UI state snapshot (including live pendingConfirmations). */
  getStateSnapshot(): SessionStateSnapshot {
    const presetHomeDir = this.getPresetHomeDir();
    const availablePresets: PresetOption[] = listPresets(presetHomeDir).map(
      (preset) => ({
        name: preset.name,
        source: preset.source,
      }),
    );

    const workspace: WorkspaceViewState = this.workspaceState.ok
      ? {
          ok: true,
          workspaceName: this.workspaceState.workspaceName,
          isMultiRoot: this.workspaceState.isMultiRoot,
        }
      : {
          ok: false,
          reason: this.workspaceState.reason,
          message: this.workspaceState.message,
        };

    const pendingConfirmations: PendingConfirmationView[] = Array.from(
      this.pendingConfirmations.values(),
      (entry) => entry.view,
    );

    return {
      sessionEpoch: this.sessionEpoch,
      activeOperation: this.activeOperation,
      workspace,
      hasApiKey: this.hasApiKey,
      model: this.settings.model,
      mode: this.settings.mode,
      preset: this.settings.preset,
      availablePresets,
      tokenUsage: this.buildTokenSnapshot(),
      ...(this.stepStatus !== undefined ? { stepStatus: this.stepStatus } : {}),
      timeline: [...this.timeline],
      pendingConfirmations,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    };
  }

  /** Produces the current status bar snapshot. */
  getStatusBarSnapshot(): StatusBarSnapshot {
    const tokenUsage = this.buildTokenSnapshot();
    return {
      usedTokens: tokenUsage.used,
      tokenBudget: tokenUsage.budget,
      usagePercent: tokenUsage.percent,
      mode: this.settings.mode,
      activeOperation: this.activeOperation,
      workspaceTrusted: this.workspaceTrusted,
      hasWorkspace: this.hasWorkspaceFolder,
      hasApiKey: this.hasApiKey,
    };
  }

  /** Replays the full state snapshot (including pendingConfirmations) to the Webview. */
  syncWebview(): void {
    if (this.disposed) {
      return;
    }
    this.emitStateSnapshot();
    this.emitStatusBar();
  }

  /** Validates an untrusted raw Webview payload and dispatches it if valid. */
  async handleRawWebviewMessage(raw: unknown): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    const parsed = parseWebviewMessage(raw);
    if (!parsed) {
      return false;
    }
    await this.handleWebviewMessage(parsed);
    return true;
  }

  /** Handles an already-validated WebviewToHostMessage. */
  async handleWebviewMessage(message: WebviewToHostMessage): Promise<void> {
    if (this.disposed) {
      return;
    }

    switch (message.type) {
      case 'ready':
        await this.refreshApiKeyStatus();
        if (!this.disposed) {
          this.emitStateSnapshot();
          this.emitStatusBar();
        }
        return;

      case 'send_message':
        await this.sendMessage(message.text);
        return;

      case 'confirm_response':
        this.resolveConfirmation(message.requestId, message.approved);
        return;

      case 'set_mode':
        this.setMode(message.mode);
        return;

      case 'set_preset':
        this.setPreset(message.preset);
        return;

      case 'compact':
        await this.compact();
        return;

      case 'clear':
        this.clear();
        return;

      case 'cancel':
        this.cancel();
        return;
    }
  }

  /** Runs a single user turn under single-flight locking. */
  async sendMessage(rawText: string): Promise<void> {
    if (this.disposed) {
      return;
    }

    const text = rawText.trim();
    if (text.length === 0) {
      return;
    }

    if (this.activeOperation !== 'idle') {
      this.emitError('Another operation is already in progress.');
      return;
    }

    if (!this.workspaceState.ok) {
      this.emitError(this.workspaceState.message);
      return;
    }

    const epoch = this.sessionEpoch;
    const flightId = ++this.nextFlightId;
    this.activeOperation = 'turn';
    this.activeFlightId = flightId;
    this.lastError = undefined;
    this.stepStatus = undefined;

    this.appendTimelineItem({
      id: this.createId(),
      kind: 'user',
      text,
      timestamp: this.now(),
    });
    this.emitStatusUpdate();
    this.emitStatusBar();

    let flightApiKey = this.activeApiKey;
    try {
      const runtime = await this.ensureRuntime(epoch);
      flightApiKey = this.activeApiKey || flightApiKey;
      if (this.disposed || epoch !== this.sessionEpoch) {
        return;
      }

      runtime.activeFlightEpoch = epoch;
      const result = await runtime.loop.runTurn(text);
      if (this.disposed || epoch !== this.sessionEpoch) {
        return;
      }

      this.stepStatus = undefined;
      this.activeOperation = 'idle';
      this.activeFlightId = undefined;

      this.appendTimelineItem({
        id: this.createId(),
        kind: 'assistant',
        text: redactSecret(result.answer, flightApiKey || this.activeApiKey),
        steps: result.steps,
        maxSteps: this.settings.maxSteps,
        stopReason: result.stopReason,
        turnUsage: result.turnUsage,
        timestamp: this.now(),
      });

      if (this.runtimeStale) {
        this.runtime = undefined;
        this.runtimeStale = false;
      }

      this.emitStatusUpdate();
      this.emitStatusBar();
    } catch (error: unknown) {
      if (this.disposed) {
        return;
      }

      if (epoch !== this.sessionEpoch) {
        return;
      }

      this.stepStatus = undefined;
      this.activeOperation = 'idle';
      this.activeFlightId = undefined;

      if (this.runtimeStale) {
        this.runtime = undefined;
        this.runtimeStale = false;
      }

      if (!(error instanceof CancelledEpochError)) {
        const rawMessage =
          error instanceof Error ? error.message : String(error);
        const safeMessage = sanitizeAndRedact(
          rawMessage,
          flightApiKey || this.activeApiKey,
          true,
        );
        this.emitError(safeMessage);
      }

      this.emitStatusUpdate();
      this.emitStatusBar();
    } finally {
      this.finalizeCancelledFlightIfMatched(flightId);
    }
  }

  /** Runs one-click conversation compaction under single-flight locking. */
  async compact(): Promise<void> {
    if (this.disposed) {
      return;
    }

    if (this.activeOperation !== 'idle') {
      this.emitError('Cannot compact while another operation is in progress.');
      return;
    }

    if (!this.workspaceState.ok) {
      this.emitError(this.workspaceState.message);
      return;
    }

    if (!this.runtime || this.runtime.loop.history.length === 0) {
      this.appendNotice('info', 'Nothing to compact: conversation is empty.');
      return;
    }

    if (this.tracker.isOverBudget()) {
      this.appendNotice(
        'warning',
        'Cannot compact: token budget exceeded. Use /clear to start a fresh session.',
      );
      return;
    }

    const epoch = this.sessionEpoch;
    const flightId = ++this.nextFlightId;
    const runtime = this.runtime;
    const flightApiKey = this.activeApiKey;
    this.activeOperation = 'compact';
    this.activeFlightId = flightId;
    this.lastError = undefined;
    this.stepStatus = { step: 1, maxSteps: 1, phase: 'compact' };
    this.emitStatusUpdate();
    this.emitStatusBar();

    try {
      runtime.activeFlightEpoch = epoch;
      const result = await runtime.loop.compactHistory();
      if (this.disposed || epoch !== this.sessionEpoch) {
        return;
      }

      this.stepStatus = undefined;
      this.activeOperation = 'idle';
      this.activeFlightId = undefined;

      if (result.compacted) {
        this.appendNotice(
          'info',
          `Compacted history (${result.previousMessageCount} -> ${result.currentMessageCount} messages, ${result.usage.totalTokens} tokens).`,
        );
      } else if (result.reason === 'token_budget') {
        this.appendNotice(
          'warning',
          'Cannot compact: token budget exceeded. Use /clear to start a fresh session.',
        );
      } else if (result.reason === 'empty_summary') {
        this.appendNotice(
          'warning',
          'Compaction returned an empty summary; history was kept unchanged.',
        );
      } else if (result.reason === 'aborted') {
        this.appendNotice('warning', 'Compaction cancelled.');
      } else {
        this.appendNotice('info', 'Nothing to compact: conversation is empty.');
      }

      if (this.runtimeStale) {
        this.runtime = undefined;
        this.runtimeStale = false;
      }

      this.emitStatusUpdate();
      this.emitStatusBar();
    } catch (error: unknown) {
      if (this.disposed || epoch !== this.sessionEpoch) {
        return;
      }

      this.stepStatus = undefined;
      this.activeOperation = 'idle';
      this.activeFlightId = undefined;

      if (this.runtimeStale) {
        this.runtime = undefined;
        this.runtimeStale = false;
      }

      if (!(error instanceof CancelledEpochError)) {
        const rawMessage =
          error instanceof Error ? error.message : String(error);
        this.emitError(
          sanitizeAndRedact(rawMessage, flightApiKey || this.activeApiKey, true),
        );
      }

      this.emitStatusUpdate();
      this.emitStatusBar();
    } finally {
      this.finalizeCancelledFlightIfMatched(flightId);
    }
  }

  /**
   * Cancels the currently active operation.
   * Bumps sessionEpoch, denies pending confirmations, and stays in `'cancelling'`
   * until the in-flight promise settles (ignoring stale callbacks), then returns to `'idle'`.
   */
  cancel(): void {
    if (this.disposed) {
      return;
    }

    if (
      this.activeOperation !== 'turn' &&
      this.activeOperation !== 'compact'
    ) {
      return;
    }

    this.sessionEpoch += 1;
    this.activeOperation = 'cancelling';
    this.cancellingFlightId = this.activeFlightId;
    this.stepStatus = undefined;
    this.denyAllPendingConfirmations();

    this.appendNotice('warning', 'Cancelling active operation...');
    this.emitStatusUpdate();
    this.emitStatusBar();
  }

  /**
   * Clears the session immediately: bumps sessionEpoch, denies pending confirmations,
   * detaches/discards the old AgentLoop and TokenTracker, and instantiates a fresh
   * TokenTracker (and fresh AgentLoop on next use) so unsettled calls cannot corrupt state.
   */
  clear(): void {
    if (this.disposed) {
      return;
    }

    this.resetSessionState('Cleared conversation history.');
  }

  /** Updates execution mode in place when idle; rejects while busy. */
  setMode(mode: ExecutionMode): boolean {
    if (this.disposed) {
      return false;
    }

    if (!isExecutionMode(mode)) {
      this.emitError(`Invalid execution mode "${String(mode)}".`);
      this.emitStateSnapshot();
      return false;
    }

    if (this.activeOperation !== 'idle') {
      this.emitError('Cannot change mode while an operation is in progress.');
      this.emitStateSnapshot();
      return false;
    }

    this.settings = { ...this.settings, mode };
    if (this.runtime) {
      this.runtime.registry.setMode(mode);
    }
    this.lastError = undefined;
    this.emitStateSnapshot();
    this.emitStatusBar();
    return true;
  }

  /** Switches prompt preset when idle (rebuilding with a fresh AgentLoop + TokenTracker); rejects while busy. */
  setPreset(preset: string): boolean {
    if (this.disposed) {
      return false;
    }

    if (this.activeOperation !== 'idle') {
      this.emitError('Cannot change preset while an operation is in progress.');
      this.emitStateSnapshot();
      return false;
    }

    if (!isValidPresetIdentifier(preset)) {
      this.emitError(`Invalid preset name "${preset}".`);
      this.emitStateSnapshot();
      return false;
    }

    const presetHomeDir = this.getPresetHomeDir();
    const resolved = resolvePreset(preset, presetHomeDir);
    if (!resolved) {
      const available = listPresets(presetHomeDir)
        .map((item) => item.name)
        .join(', ');
      this.emitError(
        `Unknown preset "${preset}". Available presets: ${available}.`,
      );
      this.emitStateSnapshot();
      return false;
    }

    if (resolved.name === this.settings.preset) {
      this.lastError = undefined;
      this.emitStateSnapshot();
      return true;
    }

    this.settings = { ...this.settings, preset: resolved.name };
    this.resetSessionState(
      `Switched preset to "${resolved.name}" and started a fresh session.`,
    );
    return true;
  }

  /**
   * Applies VS Code configuration updates.
   * Rejects structural changes (`preset`, `noContext`, `enableWebSearch`, `enableWebFetch`,
   * `model`, `tokenBudget`, `maxSteps`, `maxOutputChars`) while busy; rebuilds with a fresh
   * AgentLoop + TokenTracker when idle.
   */
  updateSettings(partial: Partial<SessionSettings>): UpdateSettingsResult {
    if (this.disposed) {
      return { applied: false, rebuilt: false, reason: 'disposed' };
    }

    const next = normalizeSettings({ ...this.settings, ...partial });
    const structuralChanged =
      next.preset !== this.settings.preset ||
      next.noContext !== this.settings.noContext ||
      next.enableWebSearch !== this.settings.enableWebSearch ||
      next.enableWebFetch !== this.settings.enableWebFetch ||
      next.model !== this.settings.model ||
      next.tokenBudget !== this.settings.tokenBudget ||
      next.maxSteps !== this.settings.maxSteps ||
      next.maxOutputChars !== this.settings.maxOutputChars;
    const modeChanged = next.mode !== this.settings.mode;

    if (!structuralChanged && !modeChanged) {
      return { applied: true, rebuilt: false };
    }

    if (this.activeOperation !== 'idle') {
      this.emitError(
        'Cannot update session settings while an operation is in progress.',
      );
      this.emitStateSnapshot();
      return { applied: false, rebuilt: false, reason: 'busy' };
    }

    if (next.preset !== this.settings.preset) {
      const presetHomeDir = this.getPresetHomeDir();
      const resolved = resolvePreset(next.preset, presetHomeDir);
      if (!resolved) {
        const available = listPresets(presetHomeDir)
          .map((item) => item.name)
          .join(', ');
        this.emitError(
          `Unknown preset "${next.preset}". Available presets: ${available}.`,
        );
        this.emitStateSnapshot();
        return { applied: false, rebuilt: false, reason: 'invalid_preset' };
      }
      next.preset = resolved.name;
    }

    this.settings = next;

    if (structuralChanged) {
      this.resetSessionState(
        'Settings updated; started a fresh session with the new configuration.',
      );
      return { applied: true, rebuilt: true };
    }

    if (this.runtime) {
      this.runtime.registry.setMode(next.mode);
    }
    this.lastError = undefined;
    this.emitStateSnapshot();
    this.emitStatusBar();
    return { applied: true, rebuilt: false };
  }

  /**
   * Updates workspace trust and folders.
   * When trust/eligibility or `folders[0]` changes, detaches old AgentLoop + TokenTracker,
   * denies pending confirmations, and resets the session cleanly.
   */
  updateWorkspace(input: WorkspaceGuardInput): void {
    if (this.disposed) {
      return;
    }

    const prev = this.workspaceState;
    const next = evaluateWorkspace(input);
    this.workspaceTrusted = input.isTrusted;
    this.hasWorkspaceFolder = input.folders.length > 0;
    this.workspaceState = next;

    const rootChanged =
      prev.ok !== next.ok ||
      (prev.ok && next.ok && prev.workspaceRoot !== next.workspaceRoot);

    if (rootChanged) {
      this.resetSessionState();
      return;
    }

    this.emitStateSnapshot();
    this.emitStatusBar();
  }

  /** Resolves a live pending confirmation by requestId. */
  resolveConfirmation(requestId: string, approved: boolean): boolean {
    if (this.disposed) {
      return false;
    }

    const entry = this.pendingConfirmations.get(requestId);
    if (!entry) {
      return false;
    }

    this.pendingConfirmations.delete(requestId);
    if (entry.epoch !== this.sessionEpoch) {
      entry.resolve(false);
      return false;
    }

    this.ui.postMessage({
      type: 'confirm_resolved',
      sessionEpoch: this.sessionEpoch,
      requestId,
      approved,
    });
    entry.resolve(approved);
    return true;
  }

  /** Disposes the controller, denying all pending confirmations and clearing references. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.sessionEpoch += 1;
    this.activeOperation = 'idle';
    this.activeFlightId = undefined;
    this.cancellingFlightId = undefined;
    this.stepStatus = undefined;
    this.denyAllPendingConfirmations(false);
    this.runtime = undefined;
    this.activeApiKey = '';
  }

  private getPresetHomeDir(): string {
    return resolveHomeDir(this.env, this.explicitHomeDir) ?? '';
  }

  private async refreshApiKeyStatus(): Promise<void> {
    try {
      const rawKey = await this.secrets.getApiKey();
      const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
      this.hasApiKey = trimmed.length > 0;
      if (!this.hasApiKey) {
        this.activeApiKey = '';
      }
    } catch {
      this.hasApiKey = false;
      this.activeApiKey = '';
    }
  }

  private async ensureRuntime(epoch: number): Promise<SessionRuntime> {
    if (!this.workspaceState.ok) {
      throw new Error(this.workspaceState.message);
    }

    if (
      this.runtime &&
      !this.runtimeStale &&
      this.runtime.workspaceRoot === this.workspaceState.workspaceRoot
    ) {
      return this.runtime;
    }

    const rawKey = await this.secrets.getApiKey();
    const apiKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (this.disposed || epoch !== this.sessionEpoch) {
      throw new CancelledEpochError();
    }

    this.hasApiKey = apiKey.length > 0;
    this.activeApiKey = apiKey;

    if (!apiKey) {
      throw new Error(
        'Gemini API key is not configured. Run "Takt: Set Gemini API Key" to set it.',
      );
    }

    const workspaceRoot = this.workspaceState.workspaceRoot;
    const presetHomeDir = this.getPresetHomeDir();
    const resolvedPreset = resolvePreset(this.settings.preset, presetHomeDir);
    if (!resolvedPreset) {
      const available = listPresets(presetHomeDir)
        .map((item) => item.name)
        .join(', ');
      throw new Error(
        `Unknown preset "${this.settings.preset}". Available presets: ${available}.`,
      );
    }

    const context: DiscoveredContext = this.settings.noContext
      ? { skills: new Map<string, DiscoveredSkill>() }
      : discoverAgentContext({
          workspaceRoot,
          env: this.env,
          explicitHomeDir: this.explicitHomeDir,
        });

    const systemInstruction = composeSystemInstruction(
      resolvedPreset.body,
      this.settings.noContext ? undefined : context,
    );

    const tools = createDefaultTools();
    if (!this.settings.noContext && context.skills.size > 0) {
      tools.push(createLoadSkillTool(context.skills));
    }
    if (this.settings.enableWebSearch) {
      const webSearchClient = this.createWebSearchClient
        ? this.createWebSearchClient({ apiKey, model: this.settings.model })
        : new GeminiWebSearchClient({ apiKey, model: this.settings.model });
      tools.push(createWebSearchTool(webSearchClient));
    }
    if (this.settings.enableWebFetch) {
      const webFetchTransport = this.createWebFetchTransport
        ? this.createWebFetchTransport()
        : createNodeWebFetchTransport();
      tools.push(createWebFetchTool(webFetchTransport));
    }

    const registry = new ToolRegistry(
      tools,
      this.settings.maxOutputChars,
      this.settings.mode,
    );
    const innerLlm = this.createLlmClient
      ? this.createLlmClient({ apiKey, model: this.settings.model })
      : new GeminiLlmClient({ apiKey, model: this.settings.model });

    const runtimeRef: { current?: SessionRuntime } = {};
    const isCurrentFlight = (): boolean =>
      !this.disposed &&
      runtimeRef.current !== undefined &&
      runtimeRef.current.activeFlightEpoch === this.sessionEpoch;

    const llm: LlmClient = {
      generate: async (params: LlmGenerateParams): Promise<LlmResponse> => {
        if (!isCurrentFlight()) {
          throw new CancelledEpochError();
        }
        const response = await innerLlm.generate(params);
        if (!isCurrentFlight()) {
          throw new CancelledEpochError();
        }
        return response;
      },
    };

    const tracker = this.tracker;
    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot,
      maxSteps: this.settings.maxSteps,
      systemInstruction,
      confirm: (toolName, args) => {
        const flightEpoch = runtimeRef.current?.activeFlightEpoch;
        if (!isCurrentFlight() || flightEpoch === undefined) {
          return Promise.resolve(false);
        }
        return this.requestConfirmation(flightEpoch, toolName, args, apiKey);
      },
      callbacks: {
        onLlmStart: (step, maxSteps) => {
          if (!isCurrentFlight()) {
            return;
          }
          const phase = this.activeOperation === 'compact' ? 'compact' : 'llm';
          this.stepStatus = { step, maxSteps, phase };
          this.emitStatusUpdate();
        },
        onLlmEnd: () => {
          if (!isCurrentFlight()) {
            return;
          }
          this.stepStatus = undefined;
          this.emitStatusUpdate();
          this.emitStatusBar();
        },
        onToolCall: (name, args) => {
          if (!isCurrentFlight()) {
            return;
          }
          this.appendTimelineItem({
            id: this.createId(),
            kind: 'tool_call',
            toolName: sanitizeText(name, false),
            summary: safeSerializeArgs(
              name,
              args,
              apiKey,
              MAX_TOOL_CALL_SUMMARY_CHARS,
            ),
            timestamp: this.now(),
          });
        },
        onToolResult: (name, result: ToolResult) => {
          if (!isCurrentFlight()) {
            return;
          }
          const safeOutput = truncateText(
            sanitizeAndRedact(result.output, apiKey, true),
            MAX_TOOL_RESULT_DISPLAY_CHARS,
          );
          this.appendTimelineItem({
            id: this.createId(),
            kind: 'tool_result',
            toolName: sanitizeText(name, false),
            ok: result.ok,
            output: safeOutput,
            truncated: Boolean(
              result.truncated ||
                result.output.length > MAX_TOOL_RESULT_DISPLAY_CHARS,
            ),
            timestamp: this.now(),
          });
          this.emitStatusUpdate();
          this.emitStatusBar();
        },
      },
    });

    const runtime: SessionRuntime = {
      workspaceRoot,
      loop,
      tracker,
      registry,
      skills: context.skills,
      apiKey,
      activeFlightEpoch: epoch,
    };
    runtimeRef.current = runtime;
    this.runtime = runtime;
    this.runtimeStale = false;
    return runtime;
  }

  private requestConfirmation(
    epoch: number,
    toolName: string,
    args: Record<string, unknown>,
    apiKey: string,
  ): Promise<boolean> {
    if (this.disposed || epoch !== this.sessionEpoch) {
      return Promise.resolve(false);
    }

    const requestId = this.createId();
    const view: PendingConfirmationView = {
      requestId,
      toolName: sanitizeText(toolName, false),
      preview: buildConfirmationPreview(toolName, args, apiKey),
      createdAt: this.now(),
    };

    return new Promise<boolean>((resolve) => {
      this.pendingConfirmations.set(requestId, {
        view,
        epoch,
        resolve,
      });

      this.ui.postMessage({
        type: 'confirm_request',
        sessionEpoch: epoch,
        confirmation: view,
      });
    });
  }

  private denyAllPendingConfirmations(notifyUi = true): void {
    const entries = Array.from(this.pendingConfirmations.entries());
    this.pendingConfirmations.clear();
    for (const [requestId, entry] of entries) {
      if (notifyUi && !this.disposed) {
        this.ui.postMessage({
          type: 'confirm_resolved',
          sessionEpoch: this.sessionEpoch,
          requestId,
          approved: false,
        });
      }
      entry.resolve(false);
    }
  }

  private resetSessionState(noticeText?: string): void {
    this.sessionEpoch += 1;
    this.activeOperation = 'idle';
    this.activeFlightId = undefined;
    this.cancellingFlightId = undefined;
    this.stepStatus = undefined;
    this.lastError = undefined;
    this.denyAllPendingConfirmations();

    // Detach and discard old AgentLoop + TokenTracker; instantiate fresh TokenTracker.
    this.runtime = undefined;
    this.runtimeStale = false;
    this.tracker = new TokenTracker(this.settings.tokenBudget);
    this.timeline = [];

    if (noticeText) {
      this.timeline.push({
        id: this.createId(),
        kind: 'notice',
        level: 'info',
        text: noticeText,
        timestamp: this.now(),
      });
    }

    this.emitStateSnapshot();
    this.emitStatusBar();
  }

  private finalizeCancelledFlightIfMatched(flightId: number): void {
    if (this.disposed) {
      return;
    }

    if (
      this.cancellingFlightId === flightId &&
      this.activeOperation === 'cancelling'
    ) {
      this.cancellingFlightId = undefined;
      this.activeFlightId = undefined;
      this.stepStatus = undefined;
      this.activeOperation = 'idle';

      if (this.runtimeStale) {
        this.runtime = undefined;
        this.runtimeStale = false;
      }

      this.appendNotice('info', 'Operation cancelled.');
      this.emitStatusUpdate();
      this.emitStatusBar();
    }
  }

  private buildTokenSnapshot(): TokenSnapshot {
    const used = this.tracker.cumulative.totalTokens;
    const budget = this.tracker.budget;
    const percent = budget > 0 ? Math.round((used / budget) * 100) : 0;
    return {
      used,
      budget,
      percent,
      remaining: this.tracker.remaining,
      isOverBudget: this.tracker.isOverBudget(),
    };
  }

  private appendTimelineItem(item: TimelineItem): void {
    this.timeline.push(item);
    if (this.timeline.length > MAX_TIMELINE_ITEMS) {
      this.timeline.splice(0, this.timeline.length - MAX_TIMELINE_ITEMS);
    }
    this.ui.postMessage({
      type: 'timeline_append',
      sessionEpoch: this.sessionEpoch,
      item,
    });
  }

  private appendNotice(
    level: 'info' | 'warning' | 'error',
    text: string,
  ): void {
    this.appendTimelineItem({
      id: this.createId(),
      kind: 'notice',
      level,
      text: redactSecret(text, this.activeApiKey),
      timestamp: this.now(),
    });
  }

  private emitError(message: string): void {
    const safeMessage = redactSecret(message, this.activeApiKey);
    this.lastError = safeMessage;
    this.ui.postMessage({
      type: 'error',
      sessionEpoch: this.sessionEpoch,
      message: safeMessage,
    });
  }

  private emitStateSnapshot(): void {
    this.ui.postMessage({
      type: 'state_snapshot',
      state: this.getStateSnapshot(),
    });
  }

  private emitStatusUpdate(): void {
    this.ui.postMessage({
      type: 'status_update',
      sessionEpoch: this.sessionEpoch,
      activeOperation: this.activeOperation,
      tokenUsage: this.buildTokenSnapshot(),
      ...(this.stepStatus !== undefined ? { stepStatus: this.stepStatus } : {}),
    });
  }

  private emitStatusBar(): void {
    this.ui.updateStatusBar(this.getStatusBarSnapshot());
  }
}
