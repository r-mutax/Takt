import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  LlmClient,
  LlmGenerateParams,
  LlmResponse,
  WebFetchTransport,
  WebSearchClient,
} from '../../../src/core-api.js';
import {
  MAX_USER_MESSAGE_CHARS,
  parseWebviewMessage,
  type HostToWebviewMessage,
  type StatusBarSnapshot,
} from '../src/protocol.js';
import {
  TaktSessionController,
  buildConfirmationPreview,
  type HostUiPort,
  type SecretStorePort,
  type SessionControllerOptions,
} from '../src/session-controller.js';
import {
  evaluateWorkspace,
  type WorkspaceGuardInput,
} from '../src/workspace-guard.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTrustedWorkspace(rootDir: string, name = 'repo'): WorkspaceGuardInput {
  return {
    isTrusted: true,
    folders: [{ scheme: 'file', fsPath: rootDir, name }],
  };
}

function createTestHarness(options: {
  workspace: WorkspaceGuardInput;
  apiKey?: string | undefined;
  explicitHomeDir?: string;
  settings?: SessionControllerOptions['settings'];
  createLlmClient?: SessionControllerOptions['createLlmClient'];
  createWebSearchClient?: SessionControllerOptions['createWebSearchClient'];
  createWebFetchTransport?: SessionControllerOptions['createWebFetchTransport'];
}) {
  let currentApiKey = options.apiKey;
  const messages: HostToWebviewMessage[] = [];
  const statusUpdates: StatusBarSnapshot[] = [];
  let idCounter = 0;

  const secrets: SecretStorePort = {
    getApiKey: vi.fn(async () => currentApiKey),
  };

  const ui: HostUiPort = {
    postMessage: (msg) => {
      messages.push(msg);
    },
    updateStatusBar: (snapshot) => {
      statusUpdates.push(snapshot);
    },
  };

  const controller = new TaktSessionController({
    secrets,
    ui,
    workspace: options.workspace,
    settings: options.settings,
    explicitHomeDir: options.explicitHomeDir ?? '',
    env: {},
    createLlmClient: options.createLlmClient,
    createWebSearchClient: options.createWebSearchClient,
    createWebFetchTransport: options.createWebFetchTransport,
    now: () => 1_700_000_000_000,
    createId: () => `id-${++idCounter}`,
  });

  return {
    controller,
    messages,
    statusUpdates,
    secrets,
    setApiKey: (next: string | undefined) => {
      currentApiKey = next;
    },
  };
}

const tempDirs: string[] = [];

function createTrackedTempDir(prefix: string): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('protocol.ts parseWebviewMessage', () => {
  it('accepts all valid WebviewToHostMessage shapes', () => {
    expect(parseWebviewMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseWebviewMessage({ type: 'compact' })).toEqual({ type: 'compact' });
    expect(parseWebviewMessage({ type: 'clear' })).toEqual({ type: 'clear' });
    expect(parseWebviewMessage({ type: 'cancel' })).toEqual({ type: 'cancel' });
    expect(parseWebviewMessage({ type: 'send_message', text: '  hello  ' })).toEqual({
      type: 'send_message',
      text: 'hello',
    });
    expect(
      parseWebviewMessage({
        type: 'send_message',
        text: 'a'.repeat(MAX_USER_MESSAGE_CHARS),
      }),
    ).toEqual({
      type: 'send_message',
      text: 'a'.repeat(MAX_USER_MESSAGE_CHARS),
    });
    expect(
      parseWebviewMessage({
        type: 'confirm_response',
        requestId: 'req-1',
        approved: true,
      }),
    ).toEqual({
      type: 'confirm_response',
      requestId: 'req-1',
      approved: true,
    });
    expect(parseWebviewMessage({ type: 'set_mode', mode: 'readonly' })).toEqual({
      type: 'set_mode',
      mode: 'readonly',
    });
    expect(parseWebviewMessage({ type: 'set_mode', mode: 'no-exec' })).toEqual({
      type: 'set_mode',
      mode: 'no-exec',
    });
    expect(parseWebviewMessage({ type: 'set_mode', mode: 'default' })).toEqual({
      type: 'set_mode',
      mode: 'default',
    });
    expect(
      parseWebviewMessage({ type: 'set_preset', preset: 'custom_1.2-beta' }),
    ).toEqual({
      type: 'set_preset',
      preset: 'custom_1.2-beta',
    });
  });

  it('rejects malformed, oversized, or untyped payloads', () => {
    const invalidPayloads: unknown[] = [
      null,
      undefined,
      'send_message',
      42,
      [],
      {},
      { type: 'unknown' },
      { type: 'send_message', text: '' },
      { type: 'send_message', text: '   \n\t  ' },
      { type: 'send_message', text: 'x'.repeat(MAX_USER_MESSAGE_CHARS + 1) },
      { type: 'send_message', text: 123 },
      { type: 'set_mode', mode: 'yolo' },
      { type: 'set_mode', mode: 1 },
      { type: 'set_preset', preset: '' },
      { type: 'set_preset', preset: 'bad preset' },
      { type: 'set_preset', preset: '../secret' },
      { type: 'set_preset', preset: '..' },
      { type: 'set_preset', preset: '.' },
      { type: 'set_preset', preset: 'a..b' },
      { type: 'confirm_response', requestId: '', approved: true },
      { type: 'confirm_response', requestId: ' req-1 ', approved: true },
      { type: 'confirm_response', requestId: 'req-1', approved: 'true' },
      { type: 'confirm_response', requestId: 'req-1', approved: 1 },
      { type: 'confirm_response', requestId: 'req-1' },
    ];

    for (const payload of invalidPayloads) {
      expect(parseWebviewMessage(payload)).toBeUndefined();
    }
  });
});

describe('workspace-guard.ts evaluateWorkspace', () => {
  it('rejects untrusted, empty, virtual URI, and blank-path workspaces', () => {
    const untrusted = evaluateWorkspace({
      isTrusted: false,
      folders: [{ scheme: 'file', fsPath: '/repo', name: 'repo' }],
    });
    expect(untrusted.ok).toBe(false);
    if (!untrusted.ok) {
      expect(untrusted.reason).toBe('untrusted');
    }

    const empty = evaluateWorkspace({ isTrusted: true, folders: [] });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.reason).toBe('empty');
    }

    const virtual = evaluateWorkspace({
      isTrusted: true,
      folders: [{ scheme: 'vscode-vfs', fsPath: '/repo', name: 'remote' }],
    });
    expect(virtual.ok).toBe(false);
    if (!virtual.ok) {
      expect(virtual.reason).toBe('virtual_uri');
    }

    const blankPath = evaluateWorkspace({
      isTrusted: true,
      folders: [{ scheme: 'file', fsPath: '   ', name: 'blank' }],
    });
    expect(blankPath.ok).toBe(false);
    if (!blankPath.ok) {
      expect(blankPath.reason).toBe('invalid_path');
    }
  });

  it('scopes trusted multi-root workspaces strictly to folders[0]', () => {
    const dirA = createTrackedTempDir('takt-ws-a-');
    const dirB = createTrackedTempDir('takt-ws-b-');

    const result = evaluateWorkspace({
      isTrusted: true,
      folders: [
        { scheme: 'file', fsPath: dirA, name: 'alpha' },
        { scheme: 'file', fsPath: dirB, name: 'beta' },
      ],
    });

    expect(result).toEqual({
      ok: true,
      workspaceRoot: path.resolve(dirA),
      workspaceName: 'alpha',
      isMultiRoot: true,
    });
  });
});

describe('buildConfirmationPreview', () => {
  it('preserves full web_search query, full web_fetch url, full run_command, bounded edit_file diff, and redacted write_file summary', () => {
    const longQuery = `search query ${'alpha-beta-gamma '.repeat(20)}end`;
    expect(longQuery.length).toBeGreaterThan(200);
    const searchPreview = buildConfirmationPreview('web_search', {
      query: longQuery,
    });
    expect(searchPreview).toEqual({
      kind: 'web_search',
      query: longQuery,
    });

    const longUrl = `https://example.com/docs/${'segment/'.repeat(30)}index.html?ref=1`;
    expect(longUrl.length).toBeGreaterThan(200);
    const fetchPreview = buildConfirmationPreview('web_fetch', {
      url: longUrl,
      maxChars: 2000,
    });
    expect(fetchPreview).toEqual({
      kind: 'web_fetch',
      url: longUrl,
      maxChars: 2000,
    });

    const longCmd = `npm test && echo "${'payload-'.repeat(30)}"\nnpm run build`;
    expect(longCmd.length).toBeGreaterThan(200);
    const cmdPreview = buildConfirmationPreview('run_command', {
      command: longCmd,
      timeoutMs: 15_000,
    });
    expect(cmdPreview).toEqual({
      kind: 'run_command',
      command: longCmd,
      timeoutMs: 15_000,
    });

    const targetLines = Array.from({ length: 14 }, (_, i) => `old line ${i + 1}`);
    const replacementLines = Array.from(
      { length: 12 },
      (_, i) => `new line ${i + 1}`,
    );
    const editPreview = buildConfirmationPreview('edit_file', {
      path: 'src/app.ts',
      target: targetLines.join('\n'),
      replacement: replacementLines.join('\n'),
      replaceAll: true,
    });
    expect(editPreview).toEqual({
      kind: 'edit_file',
      path: 'src/app.ts',
      replaceAll: true,
      targetLines: targetLines.slice(0, 10),
      targetTotalLines: 14,
      targetTruncated: true,
      replacementLines: replacementLines.slice(0, 10),
      replacementTotalLines: 12,
      replacementTruncated: true,
    });

    const secretContent = 'TOP_SECRET_FILE_BODY\nSECOND_LINE';
    const writePreview = buildConfirmationPreview('write_file', {
      path: 'notes.txt',
      content: secretContent,
    });
    expect(writePreview).toEqual({
      kind: 'write_file',
      path: 'notes.txt',
      lineCount: 2,
      byteCount: Buffer.byteLength(secretContent, 'utf8'),
    });
    expect(JSON.stringify(writePreview)).not.toContain('TOP_SECRET_FILE_BODY');
  });
});

describe('TaktSessionController', () => {
  it('runs a normal turn and supports one-click /compact', async () => {
    const workspaceDir = createTrackedTempDir('takt-turn-');
    const generate = vi
      .fn<(params: LlmGenerateParams) => Promise<LlmResponse>>()
      .mockResolvedValueOnce({
        text: 'Hello from Takt!',
        functionCalls: [],
        usage: { promptTokens: 100, candidatesTokens: 50, totalTokens: 150 },
      })
      .mockResolvedValueOnce({
        text: 'Compacted summary of conversation.',
        functionCalls: [],
        usage: { promptTokens: 40, candidatesTokens: 20, totalTokens: 60 },
      });

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: 'test-key-123',
      createLlmClient: () => ({ generate }),
    });

    await harness.controller.initialize();
    await harness.controller.handleWebviewMessage({
      type: 'send_message',
      text: 'Hi Takt',
    });

    expect(harness.controller.operation).toBe('idle');
    expect(harness.controller.tokenTracker.cumulative.totalTokens).toBe(150);
    const snapshotAfterTurn = harness.controller.getStateSnapshot();
    expect(snapshotAfterTurn.timeline.map((item) => item.kind)).toEqual([
      'user',
      'assistant',
    ]);
    expect(snapshotAfterTurn.tokenUsage.used).toBe(150);

    await harness.controller.handleWebviewMessage({ type: 'compact' });
    expect(harness.controller.operation).toBe('idle');
    expect(harness.controller.tokenTracker.cumulative.totalTokens).toBe(210);
    expect(harness.controller.agentLoop?.history.length).toBe(2);
    expect(
      harness.controller
        .getStateSnapshot()
        .timeline.some(
          (item) =>
            item.kind === 'notice' && item.text.includes('Compacted history'),
        ),
    ).toBe(true);
  });

  it('locks in cancelling state on cancel() until in-flight promise settles and ignores stale callbacks', async () => {
    const workspaceDir = createTrackedTempDir('takt-cancel-');
    const turn1Response: LlmResponse = {
      text: 'First turn answer',
      functionCalls: [],
      usage: { promptTokens: 20, candidatesTokens: 10, totalTokens: 30 },
    };
    const turn2Deferred = createDeferred<LlmResponse>();
    const turn3Response: LlmResponse = {
      text: 'Third turn after cancel',
      functionCalls: [],
      usage: { promptTokens: 25, candidatesTokens: 15, totalTokens: 40 },
    };

    let callIndex = 0;
    const generate = vi.fn(async (): Promise<LlmResponse> => {
      callIndex += 1;
      if (callIndex === 1) {
        return turn1Response;
      }
      if (callIndex === 2) {
        return turn2Deferred.promise;
      }
      return turn3Response;
    });

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: 'test-key-cancel',
      createLlmClient: () => ({ generate }),
    });

    await harness.controller.sendMessage('Turn 1');
    const epochBeforeCancel = harness.controller.epoch;

    const turn2Promise = harness.controller.sendMessage('Turn 2 slow');
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
    expect(harness.controller.operation).toBe('turn');

    harness.controller.cancel();
    expect(harness.controller.epoch).toBe(epochBeforeCancel + 1);
    expect(harness.controller.operation).toBe('cancelling');

    // Busy operations are rejected while cancelling
    await harness.controller.sendMessage('Should be blocked');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(harness.controller.setMode('readonly')).toBe(false);
    expect(harness.controller.setPreset('review')).toBe(false);

    // Resolve stale in-flight promise
    turn2Deferred.resolve({
      text: 'STALE ANSWER MUST NOT APPEAR',
      functionCalls: [],
      usage: { promptTokens: 500, candidatesTokens: 500, totalTokens: 1000 },
    });
    await turn2Promise;

    expect(harness.controller.operation).toBe('idle');
    const timelineAfterCancel = harness.controller.getStateSnapshot().timeline;
    expect(
      timelineAfterCancel.some(
        (item) =>
          item.kind === 'assistant' &&
          item.text.includes('STALE ANSWER MUST NOT APPEAR'),
      ),
    ).toBe(false);

    // Next turn works cleanly and retains Turn 1 history
    await harness.controller.sendMessage('Turn 3');
    expect(harness.controller.operation).toBe('idle');
    const finalTimeline = harness.controller.getStateSnapshot().timeline;
    expect(
      finalTimeline.some(
        (item) =>
          item.kind === 'assistant' && item.text === 'Third turn after cancel',
      ),
    ).toBe(true);
    expect(harness.controller.agentLoop?.history.length).toBe(4);
  });

  it('detaches old AgentLoop and TokenTracker on clear() during in-flight turn so unsettled calls never corrupt new state', async () => {
    const workspaceDir = createTrackedTempDir('takt-clear-detach-');
    const turn1Deferred = createDeferred<LlmResponse>();

    let llmFactoryCalls = 0;
    const llm1: LlmClient = {
      generate: vi.fn(() => turn1Deferred.promise),
    };
    const llm2: LlmClient = {
      generate: vi.fn(async () => ({
        text: 'Fresh session response',
        functionCalls: [],
        usage: { promptTokens: 30, candidatesTokens: 20, totalTokens: 50 },
      })),
    };

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: 'test-key-clear',
      createLlmClient: () => {
        llmFactoryCalls += 1;
        return llmFactoryCalls === 1 ? llm1 : llm2;
      },
    });

    const oldTracker = harness.controller.tokenTracker;
    const turn1Promise = harness.controller.sendMessage('In-flight old turn');
    await vi.waitFor(() => expect(llm1.generate).toHaveBeenCalledTimes(1));
    const oldLoop = harness.controller.agentLoop;
    expect(oldLoop).toBeDefined();

    // Clear while turn 1 is still unsettled
    harness.controller.clear();
    expect(harness.controller.operation).toBe('idle');
    expect(harness.controller.agentLoop).toBeUndefined();
    const newTracker = harness.controller.tokenTracker;
    expect(newTracker).not.toBe(oldTracker);
    expect(newTracker.cumulative.totalTokens).toBe(0);

    // Start and complete turn 2 in the new detached session BEFORE turn 1 settles
    await harness.controller.sendMessage('New session turn');
    const newLoop = harness.controller.agentLoop;
    expect(newLoop).toBeDefined();
    expect(newLoop).not.toBe(oldLoop);
    expect(newTracker.cumulative.totalTokens).toBe(50);

    // Now settle the old in-flight turn 1
    turn1Deferred.resolve({
      text: 'CORRUPTING OLD ANSWER',
      functionCalls: [],
      usage: { promptTokens: 9000, candidatesTokens: 1000, totalTokens: 10000 },
    });
    await turn1Promise;

    // Verify zero corruption of new session history, timeline, or TokenTracker
    expect(harness.controller.tokenTracker).toBe(newTracker);
    expect(harness.controller.tokenTracker.cumulative.totalTokens).toBe(50);
    expect(harness.controller.agentLoop).toBe(newLoop);
    expect(newLoop?.history.length).toBe(2);
    const snapshot = harness.controller.getStateSnapshot();
    expect(
      snapshot.timeline.some(
        (item) =>
          item.kind === 'assistant' &&
          item.text.includes('CORRUPTING OLD ANSWER'),
      ),
    ).toBe(false);
    expect(
      snapshot.timeline.some(
        (item) =>
          item.kind === 'assistant' && item.text === 'Fresh session response',
      ),
    ).toBe(true);
  });

  it('keeps pending confirmations alive across webview hide, replays them in state_snapshot on reveal, and denies on cancel/clear/workspace reset/dispose', async () => {
    const workspaceDir = createTrackedTempDir('takt-confirm-');
    let llmCallCount = 0;

    const generate = vi.fn(async (): Promise<LlmResponse> => {
      llmCallCount += 1;
      if (llmCallCount === 1) {
        return {
          functionCalls: [
            {
              type: 'function_call',
              name: 'write_file',
              args: { path: 'hello.txt', content: 'hello world\n' },
            },
          ],
          usage: { promptTokens: 10, candidatesTokens: 10, totalTokens: 20 },
        };
      }
      return {
        text: 'File written successfully.',
        functionCalls: [],
        usage: { promptTokens: 15, candidatesTokens: 10, totalTokens: 25 },
      };
    });

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: 'test-key-confirm',
      createLlmClient: () => ({ generate }),
    });

    const turnPromise = harness.controller.sendMessage('Create hello.txt');

    // Wait for confirmation request to be posted
    await vi.waitFor(() =>
      expect(
        harness.messages.some((msg) => msg.type === 'confirm_request'),
      ).toBe(true),
    );

    const confirmReq = harness.messages.find(
      (msg) => msg.type === 'confirm_request',
    );
    expect(confirmReq?.type).toBe('confirm_request');
    if (confirmReq?.type !== 'confirm_request') {
      throw new Error('Expected confirm_request');
    }
    expect(confirmReq.confirmation.toolName).toBe('write_file');
    expect(confirmReq.confirmation.preview).toEqual({
      kind: 'write_file',
      path: 'hello.txt',
      lineCount: 2,
      byteCount: 12,
    });

    // Simulate Webview hide (nothing happens to pending confirmations) & reveal (`ready`)
    const countBeforeReveal = harness.messages.length;
    await harness.controller.handleWebviewMessage({ type: 'ready' });
    const replayedSnapshot = harness.messages
      .slice(countBeforeReveal)
      .find((msg) => msg.type === 'state_snapshot');
    expect(replayedSnapshot?.type).toBe('state_snapshot');
    if (replayedSnapshot?.type !== 'state_snapshot') {
      throw new Error('Expected state_snapshot');
    }
    expect(replayedSnapshot.state.pendingConfirmations).toHaveLength(1);
    expect(replayedSnapshot.state.pendingConfirmations[0]?.requestId).toBe(
      confirmReq.confirmation.requestId,
    );

    // Approve after reveal
    await harness.controller.handleWebviewMessage({
      type: 'confirm_response',
      requestId: confirmReq.confirmation.requestId,
      approved: true,
    });

    await turnPromise;
    expect(fs.readFileSync(path.join(workspaceDir, 'hello.txt'), 'utf8')).toBe(
      'hello world\n',
    );
    expect(harness.controller.getStateSnapshot().pendingConfirmations).toEqual(
      [],
    );

    // Now trigger another confirmation and verify workspace reset denies it
    llmCallCount = 0;
    const secondTurn = harness.controller.sendMessage('Write again');
    await vi.waitFor(
      () =>
        expect(
          harness.controller.getStateSnapshot().pendingConfirmations,
        ).toHaveLength(1),
    );
    const pendingId =
      harness.controller.getStateSnapshot().pendingConfirmations[0]?.requestId;
    expect(pendingId).toBeDefined();

    harness.controller.updateWorkspace({
      isTrusted: false,
      folders: [{ scheme: 'file', fsPath: workspaceDir, name: 'repo' }],
    });

    await secondTurn;
    expect(harness.controller.getStateSnapshot().pendingConfirmations).toEqual(
      [],
    );
    expect(
      harness.messages.some(
        (msg) =>
          msg.type === 'confirm_resolved' &&
          msg.requestId === pendingId &&
          msg.approved === false,
      ),
    ).toBe(true);
  });

  it('switches mode in place when idle and rebuilds fresh AgentLoop + TokenTracker on preset/config changes', async () => {
    const workspaceDir = createTrackedTempDir('takt-mode-preset-');
    const fakeHome = createTrackedTempDir('takt-home-');
    const presetsDir = path.join(fakeHome, '.agents', 'presets');
    fs.mkdirSync(presetsDir, { recursive: true });
    fs.writeFileSync(
      path.join(presetsDir, 'architect.md'),
      'You are Takt in architect preset mode.',
      'utf8',
    );

    const observedParams: LlmGenerateParams[] = [];
    const generate = vi.fn(
      async (params: LlmGenerateParams): Promise<LlmResponse> => {
        observedParams.push(params);
        return {
          text: 'Done',
          functionCalls: [],
          usage: { promptTokens: 50, candidatesTokens: 25, totalTokens: 75 },
        };
      },
    );

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: 'test-key-preset',
      explicitHomeDir: fakeHome,
      createLlmClient: () => ({ generate }),
    });

    // Custom preset appears in availablePresets
    const initialSnapshot = harness.controller.getStateSnapshot();
    expect(initialSnapshot.availablePresets.map((p) => p.name)).toEqual([
      'default',
      'review',
      'explain',
      'architect',
    ]);

    await harness.controller.sendMessage('Turn 1');
    const loopBeforeMode = harness.controller.agentLoop;
    const trackerBeforeMode = harness.controller.tokenTracker;
    expect(observedParams[0]?.tools.map((t) => t.name)).toContain('run_command');

    // Mode switch updates ToolRegistry in place without rebuilding AgentLoop/TokenTracker
    expect(harness.controller.setMode('readonly')).toBe(true);
    expect(harness.controller.agentLoop).toBe(loopBeforeMode);
    expect(harness.controller.tokenTracker).toBe(trackerBeforeMode);
    expect(harness.controller.tokenTracker.cumulative.totalTokens).toBe(75);

    await harness.controller.sendMessage('Turn 2 readonly');
    const readonlyToolNames = observedParams[1]?.tools.map((t) => t.name) ?? [];
    expect(readonlyToolNames).toContain('read_file');
    expect(readonlyToolNames).not.toContain('run_command');
    expect(readonlyToolNames).not.toContain('write_file');

    // Switching preset rebuilds with a fresh AgentLoop + fresh TokenTracker
    expect(harness.controller.setPreset('architect')).toBe(true);
    expect(harness.controller.agentLoop).toBeUndefined();
    const trackerAfterPreset = harness.controller.tokenTracker;
    expect(trackerAfterPreset).not.toBe(trackerBeforeMode);
    expect(trackerAfterPreset.cumulative.totalTokens).toBe(0);

    await harness.controller.sendMessage('Turn 3 architect');
    expect(harness.controller.agentLoop).not.toBe(loopBeforeMode);
    expect(observedParams[2]?.systemInstruction).toContain(
      'You are Takt in architect preset mode.',
    );

    // Structural updateSettings also rebuilds when idle
    const trackerBeforeSettings = harness.controller.tokenTracker;
    const updateRes = harness.controller.updateSettings({
      enableWebSearch: true,
    });
    expect(updateRes).toEqual({ applied: true, rebuilt: true });
    expect(harness.controller.tokenTracker).not.toBe(trackerBeforeSettings);
  });

  it('conditionally registers load_skill, web_search, and web_fetch mirroring CLI', async () => {
    const workspaceDir = createTrackedTempDir('takt-tools-');
    const skillDir = path.join(workspaceDir, '.agents', 'skills', 'my-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: my-skill\ndescription: Helper skill\n---\nBody.\n',
      'utf8',
    );

    const runAndCaptureTools = async (
      settings: SessionControllerOptions['settings'],
    ): Promise<string[]> => {
      let capturedTools: string[] = [];
      const mockSearch: WebSearchClient = {
        search: vi.fn(async () => ({
          summary: '',
          sources: [],
          usage: { promptTokens: 0, candidatesTokens: 0, totalTokens: 0 },
        })),
      };
      const mockFetch: WebFetchTransport = {
        fetch: vi.fn(async () => ({
          status: 200,
          finalUrl: 'https://example.com',
          contentType: 'text/plain',
          body: 'ok',
          truncatedBytes: false,
        })),
      };

      const harness = createTestHarness({
        workspace: makeTrustedWorkspace(workspaceDir),
        apiKey: 'test-key-tools',
        explicitHomeDir: '',
        settings,
        createLlmClient: () => ({
          generate: async (params) => {
            capturedTools = params.tools.map((t) => t.name);
            return {
              text: 'ok',
              functionCalls: [],
              usage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
            };
          },
        }),
        createWebSearchClient: () => mockSearch,
        createWebFetchTransport: () => mockFetch,
      });

      await harness.controller.sendMessage('Inspect tools');
      return capturedTools;
    };

    // Default with workspace skill present -> load_skill included, web_search & web_fetch excluded
    const withSkill = await runAndCaptureTools({
      noContext: false,
      enableWebSearch: false,
      enableWebFetch: false,
    });
    expect(withSkill).toContain('read_file');
    expect(withSkill).toContain('load_skill');
    expect(withSkill).not.toContain('web_search');
    expect(withSkill).not.toContain('web_fetch');

    // noContext: true -> load_skill excluded even though skill exists
    const noContextTools = await runAndCaptureTools({
      noContext: true,
      enableWebSearch: false,
      enableWebFetch: false,
    });
    expect(noContextTools).not.toContain('load_skill');

    // enableWebSearch + enableWebFetch -> both included
    const withNetwork = await runAndCaptureTools({
      noContext: true,
      enableWebSearch: true,
      enableWebFetch: true,
    });
    expect(withNetwork).toContain('web_search');
    expect(withNetwork).toContain('web_fetch');

    // Empty workspace with no skills -> load_skill omitted even when noContext: false
    const emptyWorkspace = createTrackedTempDir('takt-no-skills-');
    let emptyTools: string[] = [];
    const emptyHarness = createTestHarness({
      workspace: makeTrustedWorkspace(emptyWorkspace),
      apiKey: 'test-key-noskills',
      explicitHomeDir: '',
      settings: { noContext: false },
      createLlmClient: () => ({
        generate: async (params) => {
          emptyTools = params.tools.map((t) => t.name);
          return {
            text: 'ok',
            functionCalls: [],
            usage: { promptTokens: 1, candidatesTokens: 1, totalTokens: 2 },
          };
        },
      }),
    });
    await emptyHarness.controller.sendMessage('Check empty skills');
    expect(emptyTools).not.toContain('load_skill');
  });

  it('denies pending confirmations on cancel() and clear() and rejects structural settings updates while busy', async () => {
    const workspaceDir = createTrackedTempDir('takt-busy-guard-');
    const generate = vi.fn(async (): Promise<LlmResponse> => ({
      functionCalls: [
        {
          type: 'function_call',
          name: 'run_command',
          args: { command: 'echo test' },
        },
      ],
      usage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
    }));

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: 'test-key-busy',
      createLlmClient: () => ({ generate }),
    });

    const turnPromise = harness.controller.sendMessage('Run command');
    await vi.waitFor(
      () =>
        expect(
          harness.controller.getStateSnapshot().pendingConfirmations,
        ).toHaveLength(1),
    );

    // Structural settings updates are rejected while busy
    expect(
      harness.controller.updateSettings({
        noContext: true,
        enableWebSearch: true,
        enableWebFetch: true,
      }),
    ).toEqual({ applied: false, rebuilt: false, reason: 'busy' });

    const reqId =
      harness.controller.getStateSnapshot().pendingConfirmations[0]?.requestId;
    harness.controller.cancel();
    await turnPromise;

    expect(harness.controller.operation).toBe('idle');
    expect(harness.controller.getStateSnapshot().pendingConfirmations).toEqual(
      [],
    );
    expect(
      harness.messages.some(
        (msg) =>
          msg.type === 'confirm_resolved' &&
          msg.requestId === reqId &&
          msg.approved === false,
      ),
    ).toBe(true);
  });

  it('refuses untrusted/virtual workspaces and malformed messages without calling LLM', async () => {
    const generate = vi.fn();

    const untrustedHarness = createTestHarness({
      workspace: {
        isTrusted: false,
        folders: [{ scheme: 'file', fsPath: '/repo', name: 'repo' }],
      },
      apiKey: 'test-key-refuse',
      createLlmClient: () => ({ generate }),
    });

    await untrustedHarness.controller.sendMessage('Run something');
    expect(generate).not.toHaveBeenCalled();
    expect(
      untrustedHarness.messages.some(
        (msg) =>
          msg.type === 'error' &&
          msg.message.toLowerCase().includes('not trusted'),
      ),
    ).toBe(true);

    // Malformed raw webview message returns false and does nothing
    const handled = await untrustedHarness.controller.handleRawWebviewMessage({
      type: 'set_mode',
      mode: 'invalid-mode',
    });
    expect(handled).toBe(false);
    expect(generate).not.toHaveBeenCalled();
  });

  it('never leaks API keys in snapshots, confirmation previews, tool outputs, or errors', async () => {
    const workspaceDir = createTrackedTempDir('takt-secret-');
    const secretApiKey = 'AIzaSy-SUPER-SECRET-TEST-KEY-99999';

    const generate = vi.fn(async (): Promise<LlmResponse> => {
      throw new Error(`Request failed for key=${secretApiKey}`);
    });

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: secretApiKey,
      createLlmClient: () => ({ generate }),
    });

    await harness.controller.initialize();
    await harness.controller.sendMessage('Trigger error');

    const serializedMessages = JSON.stringify(harness.messages);
    const serializedStatus = JSON.stringify(harness.statusUpdates);
    const serializedSnapshot = JSON.stringify(
      harness.controller.getStateSnapshot(),
    );

    expect(serializedMessages).not.toContain(secretApiKey);
    expect(serializedStatus).not.toContain(secretApiKey);
    expect(serializedSnapshot).not.toContain(secretApiKey);

    // Confirmation preview also redacts API key if present in tool arguments
    const preview = buildConfirmationPreview(
      'run_command',
      { command: `curl -H "x-api-key: ${secretApiKey}" https://example.com` },
      secretApiKey,
    );
    expect(JSON.stringify(preview)).not.toContain(secretApiKey);
    expect(JSON.stringify(preview)).toContain('[REDACTED]');
  });

  it('denies pending confirmations cleanly on dispose()', async () => {
    const workspaceDir = createTrackedTempDir('takt-dispose-');
    let llmCall = 0;

    const harness = createTestHarness({
      workspace: makeTrustedWorkspace(workspaceDir),
      apiKey: 'test-key-dispose',
      createLlmClient: () => ({
        generate: async () => {
          llmCall += 1;
          if (llmCall === 1) {
            return {
              functionCalls: [
                {
                  type: 'function_call',
                  name: 'run_command',
                  args: { command: 'echo hello' },
                },
              ],
              usage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
            };
          }
          return {
            text: 'done',
            functionCalls: [],
            usage: { promptTokens: 5, candidatesTokens: 5, totalTokens: 10 },
          };
        },
      }),
    });

    const turnPromise = harness.controller.sendMessage('Run echo');
    await vi.waitFor(() =>
      expect(
        harness.controller.getStateSnapshot().pendingConfirmations,
      ).toHaveLength(1),
    );

    harness.controller.dispose();
    await turnPromise;
    expect(harness.controller.getStateSnapshot().pendingConfirmations).toEqual(
      [],
    );
  });
});
