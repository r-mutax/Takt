import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { LlmClient, LlmResponse } from '../../../src/core-api.js';
import type {
  HostToWebviewMessage,
  SessionStateSnapshot,
  StatusBarSnapshot,
} from '../src/protocol.js';
import {
  DEFAULT_VSCODE_MODEL,
  TaktSessionController,
} from '../src/session-controller.js';
import {
  FOCUS_CHAT_COMMAND,
  TaktStatusBar,
  formatStatusBarText,
  formatStatusBarTooltip,
  type StatusBarItemLike,
} from '../src/status-bar.js';
import {
  TAKT_CHAT_VIEW_ID,
  TaktWebviewViewProvider,
  WEBVIEW_VIEW_REGISTRATION_OPTIONS,
  buildWebviewHtml,
} from '../src/webview-provider.js';

interface FakeUri {
  scheme: string;
  fsPath: string;
  path: string;
  toString(): string;
}

function makeFakeUri(fsPath: string, scheme = 'file'): FakeUri {
  const normalized = fsPath.replace(/\\/g, '/');
  return {
    scheme,
    fsPath,
    path: normalized,
    toString: () => `${scheme}://${normalized}`,
  };
}

function joinFakeUri(base: vscode.Uri, ...segments: string[]): vscode.Uri {
  const joined = path.join(base.fsPath, ...segments);
  return makeFakeUri(joined, base.scheme) as unknown as vscode.Uri;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class FakeWebviewView {
  visible = true;
  readonly postedMessages: HostToWebviewMessage[] = [];
  options: vscode.WebviewOptions = {};
  html = '';
  readonly cspSource = 'https://webview.vscode-cdn.test';

  private receiveListeners: Array<(msg: unknown) => void> = [];
  private visibilityListeners: Array<() => void> = [];
  private disposeListeners: Array<() => void> = [];

  readonly webview: vscode.Webview;

  constructor() {
    const self = this;
    this.webview = {
      get options(): vscode.WebviewOptions {
        return self.options;
      },
      set options(value: vscode.WebviewOptions) {
        self.options = value;
      },
      get html(): string {
        return self.html;
      },
      set html(value: string) {
        self.html = value;
      },
      cspSource: self.cspSource,
      asWebviewUri: (uri: vscode.Uri) =>
        makeFakeUri(
          `/webview-asset${uri.path}`,
          'https',
        ) as unknown as vscode.Uri,
      postMessage: async (message: unknown) => {
        self.postedMessages.push(message as HostToWebviewMessage);
        return true;
      },
      onDidReceiveMessage: (listener: (e: unknown) => unknown) => {
        self.receiveListeners.push(listener);
        return {
          dispose: () => {
            self.receiveListeners = self.receiveListeners.filter(
              (l) => l !== listener,
            );
          },
        };
      },
    } as unknown as vscode.Webview;
  }

  onDidChangeVisibility(listener: () => unknown): vscode.Disposable {
    this.visibilityListeners.push(listener);
    return {
      dispose: () => {
        this.visibilityListeners = this.visibilityListeners.filter(
          (l) => l !== listener,
        );
      },
    };
  }

  onDidDispose(listener: () => unknown): vscode.Disposable {
    this.disposeListeners.push(listener);
    return {
      dispose: () => {
        this.disposeListeners = this.disposeListeners.filter(
          (l) => l !== listener,
        );
      },
    };
  }

  emitReceiveMessage(raw: unknown): void {
    for (const listener of [...this.receiveListeners]) {
      listener(raw);
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    for (const listener of [...this.visibilityListeners]) {
      listener();
    }
  }

  disposeView(): void {
    for (const listener of [...this.disposeListeners]) {
      listener();
    }
  }

  asVscodeWebviewView(): vscode.WebviewView {
    return this as unknown as vscode.WebviewView;
  }
}

// Hoisted mock state for testing extension.ts activation & VS Code host wiring.
const vscodeMockState = vi.hoisted(() => {
  const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const secretsMap = new Map<string, string>();
  const secretChangeListeners: Array<(e: { key: string }) => void> = [];
  const trustListeners: Array<() => void> = [];
  const folderListeners: Array<() => void> = [];
  const configListeners: Array<
    (e: { affectsConfiguration: (section: string) => boolean }) => void
  > = [];

  let isTrusted = true;
  let workspaceFolders: Array<{
    uri: { scheme: string; fsPath: string; path: string; toString(): string };
    name: string;
  }> = [];
  let configValues = new Map<string, unknown>();
  let inputBoxResult: string | undefined;
  let registeredProvider:
    | {
        viewId: string;
        provider: vscode.WebviewViewProvider;
        options: unknown;
      }
    | undefined;
  const executedCommands: string[] = [];
  const infoMessages: string[] = [];
  const createdStatusBarItems: StatusBarItemLike[] = [];

  const reset = () => {
    commandHandlers.clear();
    secretsMap.clear();
    secretChangeListeners.length = 0;
    trustListeners.length = 0;
    folderListeners.length = 0;
    configListeners.length = 0;
    isTrusted = true;
    workspaceFolders = [];
    configValues = new Map<string, unknown>();
    inputBoxResult = undefined;
    registeredProvider = undefined;
    executedCommands.length = 0;
    infoMessages.length = 0;
    createdStatusBarItems.length = 0;
  };

  return {
    commandHandlers,
    secretsMap,
    secretChangeListeners,
    trustListeners,
    folderListeners,
    configListeners,
    get isTrusted() {
      return isTrusted;
    },
    set isTrusted(value: boolean) {
      isTrusted = value;
    },
    get workspaceFolders() {
      return workspaceFolders;
    },
    set workspaceFolders(
      value: Array<{
        uri: { scheme: string; fsPath: string; path: string; toString(): string };
        name: string;
      }>,
    ) {
      workspaceFolders = value;
    },
    configValues,
    get inputBoxResult() {
      return inputBoxResult;
    },
    set inputBoxResult(value: string | undefined) {
      inputBoxResult = value;
    },
    get registeredProvider() {
      return registeredProvider;
    },
    set registeredProvider(value) {
      registeredProvider = value;
    },
    executedCommands,
    infoMessages,
    createdStatusBarItems,
    reset,
  };
});

vi.mock('vscode', () => {
  return {
    StatusBarAlignment: { Left: 1, Right: 2 },
    Uri: {
      joinPath: (base: vscode.Uri, ...segments: string[]) =>
        joinFakeUri(base, ...segments),
    },
    window: {
      createStatusBarItem: (): StatusBarItemLike => {
        const item: StatusBarItemLike = {
          text: '',
          tooltip: undefined,
          command: undefined,
          show: vi.fn(),
          dispose: vi.fn(),
        };
        vscodeMockState.createdStatusBarItems.push(item);
        return item;
      },
      registerWebviewViewProvider: (
        viewId: string,
        provider: vscode.WebviewViewProvider,
        options?: unknown,
      ) => {
        vscodeMockState.registeredProvider = { viewId, provider, options };
        return { dispose: vi.fn() };
      },
      showInputBox: vi.fn(async () => vscodeMockState.inputBoxResult),
      showInformationMessage: vi.fn(async (msg: string) => {
        vscodeMockState.infoMessages.push(msg);
        return undefined;
      }),
    },
    commands: {
      registerCommand: (
        id: string,
        handler: (...args: unknown[]) => unknown,
      ) => {
        vscodeMockState.commandHandlers.set(id, handler);
        return {
          dispose: () => {
            vscodeMockState.commandHandlers.delete(id);
          },
        };
      },
      executeCommand: vi.fn(async (cmd: string) => {
        vscodeMockState.executedCommands.push(cmd);
        return undefined;
      }),
    },
    workspace: {
      get isTrusted() {
        return vscodeMockState.isTrusted;
      },
      get workspaceFolders() {
        return vscodeMockState.workspaceFolders;
      },
      getConfiguration: () => ({
        get: <T>(key: string, defaultValue: T): T =>
          vscodeMockState.configValues.has(key)
            ? (vscodeMockState.configValues.get(key) as T)
            : defaultValue,
      }),
      onDidGrantWorkspaceTrust: (listener: () => void) => {
        vscodeMockState.trustListeners.push(listener);
        return { dispose: vi.fn() };
      },
      onDidChangeWorkspaceFolders: (listener: () => void) => {
        vscodeMockState.folderListeners.push(listener);
        return { dispose: vi.fn() };
      },
      onDidChangeConfiguration: (
        listener: (e: {
          affectsConfiguration: (section: string) => boolean;
        }) => void,
      ) => {
        vscodeMockState.configListeners.push(listener);
        return { dispose: vi.fn() };
      },
    },
  };
});

describe('TaktWebviewViewProvider', () => {
  const tempDirs: string[] = [];

  function makeWorkspaceDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-vscode-wp-'));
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

  it('restricts localResourceRoots strictly to [dist, media] and mounts #app', () => {
    const rootDir = makeWorkspaceDir();
    const extDir = path.join(rootDir, 'ext');
    const extensionUri = makeFakeUri(extDir) as unknown as vscode.Uri;

    let providerRef: TaktWebviewViewProvider | undefined;
    const controller = new TaktSessionController({
      secrets: { getApiKey: async () => 'secret-should-not-appear' },
      ui: {
        postMessage: (msg) => providerRef?.postMessage(msg),
        updateStatusBar: () => {},
      },
      workspace: {
        isTrusted: true,
        folders: [{ scheme: 'file', fsPath: rootDir, name: 'repo' }],
      },
      explicitHomeDir: '',
    });

    providerRef = new TaktWebviewViewProvider(
      extensionUri,
      controller,
      joinFakeUri,
    );

    const view = new FakeWebviewView();
    providerRef.resolveWebviewView(
      view.asVscodeWebviewView(),
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken,
    );

    expect(view.options.enableScripts).toBe(true);
    const roots = (view.options.localResourceRoots ?? []).map((u) => u.fsPath);
    expect(roots).toEqual([
      path.join(extDir, 'dist'),
      path.join(extDir, 'media'),
    ]);

    expect(view.html).toContain('<div id="app"></div>');
    expect(view.html).toContain('media/webview.css');
    expect(view.html).toContain('dist/webview.js');
    expect(view.html).not.toContain('secret-should-not-appear');
    expect(view.html).not.toContain('unsafe-inline');
    expect(view.html).not.toContain('unsafe-eval');

    providerRef.dispose();
    controller.dispose();
  });

  it('enforces strict per-render cryptographic nonce CSP without unsafe-inline or API keys', () => {
    const rootDir = makeWorkspaceDir();
    const extUri = makeFakeUri(path.join(rootDir, 'ext')) as unknown as vscode.Uri;
    const secretKey = 'AIzaSyTestSecretKeyValue12345';

    let providerRef: TaktWebviewViewProvider | undefined;
    const controller = new TaktSessionController({
      secrets: { getApiKey: async () => secretKey },
      ui: {
        postMessage: (msg) => providerRef?.postMessage(msg),
        updateStatusBar: () => {},
      },
      workspace: {
        isTrusted: true,
        folders: [{ scheme: 'file', fsPath: rootDir, name: 'repo' }],
      },
      explicitHomeDir: '',
    });

    providerRef = new TaktWebviewViewProvider(extUri, controller, joinFakeUri);

    const view1 = new FakeWebviewView();
    providerRef.resolveWebviewView(
      view1.asVscodeWebviewView(),
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken,
    );

    const view2 = new FakeWebviewView();
    providerRef.resolveWebviewView(
      view2.asVscodeWebviewView(),
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken,
    );

    const nonceMatch1 = /script-src 'nonce-([^']+)'/.exec(view1.html);
    const nonceMatch2 = /script-src 'nonce-([^']+)'/.exec(view2.html);
    expect(nonceMatch1).not.toBeNull();
    expect(nonceMatch2).not.toBeNull();

    const nonce1 = nonceMatch1![1];
    const nonce2 = nonceMatch2![1];
    expect(nonce1).not.toBe(nonce2);
    expect(Buffer.from(nonce1, 'base64').byteLength).toBe(16);
    expect(Buffer.from(nonce2, 'base64').byteLength).toBe(16);

    const expectedCsp1 = `default-src 'none'; style-src ${view1.cspSource}; img-src ${view1.cspSource}; script-src 'nonce-${nonce1}';`;
    expect(view1.html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${expectedCsp1}" />`,
    );
    expect(view1.html).toContain(`<script nonce="${nonce1}"`);
    expect(view1.html).not.toContain('unsafe-inline');
    expect(view1.html).not.toContain('unsafe-eval');
    expect(view1.html).not.toContain(secretKey);

    // Also verify buildWebviewHtml escapes attributes cleanly.
    const html = buildWebviewHtml({
      cspSource: 'https://csp.example',
      styleUri: 'https://csp.example/media/webview.css',
      scriptUri: 'https://csp.example/dist/webview.js',
      nonce: 'abc123==',
    });
    expect(html).toContain("script-src 'nonce-abc123==';");

    providerRef.dispose();
    controller.dispose();
  });

  it('survives hide/dispose and replays pendingConfirmations via state_snapshot on reveal without denying', async () => {
    const rootDir = makeWorkspaceDir();
    const extUri = makeFakeUri(path.join(rootDir, 'ext')) as unknown as vscode.Uri;
    const statusSnapshots: StatusBarSnapshot[] = [];

    let llmCalls = 0;
    const llm: LlmClient = {
      generate: async (): Promise<LlmResponse> => {
        llmCalls += 1;
        if (llmCalls === 1) {
          return {
            text: '',
            functionCalls: [
              {
                type: 'function_call',
                name: 'write_file',
                args: { path: 'notes.txt', content: 'hello\nworld' },
              },
            ],
            usage: {
              promptTokens: 10,
              candidatesTokens: 5,
              totalTokens: 15,
            },
          };
        }
        return {
          text: 'File written.',
          functionCalls: [],
          usage: {
            promptTokens: 12,
            candidatesTokens: 6,
            totalTokens: 18,
          },
        };
      },
    };

    let providerRef: TaktWebviewViewProvider | undefined;
    const controller = new TaktSessionController({
      secrets: { getApiKey: async () => 'test-api-key' },
      ui: {
        postMessage: (msg) => providerRef?.postMessage(msg),
        updateStatusBar: (snap) => statusSnapshots.push(snap),
      },
      workspace: {
        isTrusted: true,
        folders: [{ scheme: 'file', fsPath: rootDir, name: 'repo' }],
      },
      explicitHomeDir: '',
      createLlmClient: () => llm,
    });

    providerRef = new TaktWebviewViewProvider(extUri, controller, joinFakeUri);
    await controller.initialize();

    const view1 = new FakeWebviewView();
    providerRef.resolveWebviewView(
      view1.asVscodeWebviewView(),
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken,
    );

    const turnDone = createDeferred<void>();
    const sendPromise = controller.sendMessage('write notes.txt').then(() => {
      turnDone.resolve();
    });

    // Wait until confirm_request has been emitted.
    await vi.waitFor(() => {
      expect(
        view1.postedMessages.some((m) => m.type === 'confirm_request'),
      ).toBe(true);
    });

    // Hide the webview via visibility change, then simulate VS Code disposing hidden webview.
    view1.setVisible(false);
    expect(controller.getStateSnapshot().pendingConfirmations).toHaveLength(1);

    view1.disposeView();
    expect(controller.getStateSnapshot().pendingConfirmations).toHaveLength(1);

    // Scenario A: Webview becomes visible again (re-resolved by VS Code because retainContextWhenHidden: false).
    const view2 = new FakeWebviewView();
    providerRef.resolveWebviewView(
      view2.asVscodeWebviewView(),
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken,
    );

    const snapshots = view2.postedMessages.filter(
      (m): m is { type: 'state_snapshot'; state: SessionStateSnapshot } =>
        m.type === 'state_snapshot',
    );
    expect(snapshots.length).toBeGreaterThanOrEqual(1);
    const latestSnapshot = snapshots[snapshots.length - 1]!.state;
    expect(latestSnapshot.pendingConfirmations).toHaveLength(1);
    expect(latestSnapshot.pendingConfirmations[0]!.toolName).toBe('write_file');

    // Also verify visibility toggle from false -> true replays state_snapshot.
    const countBeforeShow = view2.postedMessages.length;
    view2.setVisible(false);
    expect(view2.postedMessages.length).toBe(countBeforeShow);
    view2.setVisible(true);
    expect(view2.postedMessages.length).toBeGreaterThan(countBeforeShow);

    // Approve confirmation through raw webview message (strictly parsed).
    const requestId = latestSnapshot.pendingConfirmations[0]!.requestId;
    view2.emitReceiveMessage({ type: 'invalid_garbage', foo: 123 });
    expect(controller.getStateSnapshot().pendingConfirmations).toHaveLength(1);

    view2.emitReceiveMessage({
      type: 'confirm_response',
      requestId,
      approved: true,
    });

    await sendPromise;
    await turnDone.promise;

    expect(controller.getStateSnapshot().pendingConfirmations).toHaveLength(0);
    expect(fs.readFileSync(path.join(rootDir, 'notes.txt'), 'utf8')).toBe(
      'hello\nworld',
    );

    providerRef.dispose();
    controller.dispose();
  });

  it('rejects malformed Webview messages and forwards valid ones', async () => {
    const rootDir = makeWorkspaceDir();
    const extUri = makeFakeUri(path.join(rootDir, 'ext')) as unknown as vscode.Uri;

    let providerRef: TaktWebviewViewProvider | undefined;
    const controller = new TaktSessionController({
      secrets: { getApiKey: async () => undefined },
      ui: {
        postMessage: (msg) => providerRef?.postMessage(msg),
        updateStatusBar: () => {},
      },
      workspace: {
        isTrusted: true,
        folders: [{ scheme: 'file', fsPath: rootDir, name: 'repo' }],
      },
      explicitHomeDir: '',
    });

    providerRef = new TaktWebviewViewProvider(extUri, controller, joinFakeUri);
    const view = new FakeWebviewView();
    providerRef.resolveWebviewView(
      view.asVscodeWebviewView(),
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken,
    );

    // Malformed mode should be ignored, valid mode should apply.
    view.emitReceiveMessage({ type: 'set_mode', mode: 'unsafe-mode' });
    expect(controller.getStateSnapshot().mode).toBe('default');

    view.emitReceiveMessage({ type: 'set_mode', mode: 'readonly' });
    await vi.waitFor(() => {
      expect(controller.getStateSnapshot().mode).toBe('readonly');
    });

    providerRef.dispose();
    controller.dispose();
  });
});

describe('TaktStatusBar', () => {
  it('formats status bar text as `Takt: <pct>% · <mode>` and focuses chat on click', () => {
    const snapshot: StatusBarSnapshot = {
      usedTokens: 6_000,
      tokenBudget: 50_000,
      usagePercent: 12,
      mode: 'readonly',
      activeOperation: 'idle',
      workspaceTrusted: true,
      hasWorkspace: true,
      hasApiKey: true,
    };

    expect(formatStatusBarText(snapshot)).toBe('Takt: 12% · readonly');
    expect(
      formatStatusBarText({ ...snapshot, usagePercent: -4, mode: 'no-exec' }),
    ).toBe('Takt: 0% · no-exec');

    const tooltip = formatStatusBarTooltip(snapshot);
    expect(tooltip).toContain('readonly');
    expect(tooltip).toContain('12%');

    const mockItem: StatusBarItemLike = {
      text: '',
      tooltip: undefined,
      command: undefined,
      show: vi.fn(),
      dispose: vi.fn(),
    };

    const statusBar = new TaktStatusBar(mockItem);
    expect(mockItem.command).toBe(FOCUS_CHAT_COMMAND);
    statusBar.update(snapshot);
    expect(mockItem.text).toBe('Takt: 12% · readonly');
    expect(mockItem.show).toHaveBeenCalled();

    statusBar.dispose();
    expect(mockItem.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('Extension Host activation (SecretStorage, commands, trust/folders, CSP registration)', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    vscodeMockState.reset();
  });

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('wires SecretStorage, commands, retainContextWhenHidden: false, and workspace/config listeners without reading .env', async () => {
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-ext-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-ext-b-'));
    tempDirs.push(dirA, dirB);

    // Write a .env file in the workspace to verify it is NEVER auto-read.
    fs.writeFileSync(path.join(dirA, '.env'), 'GEMINI_API_KEY=env-leak-should-not-load\n');

    vscodeMockState.isTrusted = false;
    vscodeMockState.workspaceFolders = [
      { uri: makeFakeUri(dirA), name: 'projectA' },
    ];

    const subscriptions: Array<{ dispose(): void }> = [];
    const context = {
      extensionUri: makeFakeUri(path.join(dirA, 'ext')) as unknown as vscode.Uri,
      subscriptions,
      secrets: {
        get: vi.fn(async (key: string) => vscodeMockState.secretsMap.get(key)),
        store: vi.fn(async (key: string, value: string) => {
          vscodeMockState.secretsMap.set(key, value);
          for (const listener of vscodeMockState.secretChangeListeners) {
            listener({ key });
          }
        }),
        delete: vi.fn(async (key: string) => {
          vscodeMockState.secretsMap.delete(key);
          for (const listener of vscodeMockState.secretChangeListeners) {
            listener({ key });
          }
        }),
        onDidChange: (listener: (e: { key: string }) => void) => {
          vscodeMockState.secretChangeListeners.push(listener);
          return { dispose: vi.fn() };
        },
      },
    } as unknown as vscode.ExtensionContext;

    const {
      GEMINI_API_KEY_SECRET,
      activate,
      deactivate,
    } = await import('../src/extension.js');

    await activate(context);

    expect(vscodeMockState.registeredProvider?.viewId).toBe(TAKT_CHAT_VIEW_ID);
    expect(vscodeMockState.registeredProvider?.options).toEqual(
      WEBVIEW_VIEW_REGISTRATION_OPTIONS,
    );

    const view = new FakeWebviewView();
    vscodeMockState.registeredProvider!.provider.resolveWebviewView(
      view.asVscodeWebviewView(),
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken,
    );

    const initialSnapshot = view.postedMessages.find(
      (m): m is { type: 'state_snapshot'; state: SessionStateSnapshot } =>
        m.type === 'state_snapshot',
    );
    expect(initialSnapshot).toBeDefined();
    expect(initialSnapshot!.state.hasApiKey).toBe(false);
    expect(initialSnapshot!.state.model).toBe(DEFAULT_VSCODE_MODEL);
    expect(initialSnapshot!.state.workspace).toEqual({
      ok: false,
      reason: 'untrusted',
      message:
        'Workspace is not trusted. Grant Workspace Trust in VS Code to enable Takt.',
    });

    // Grant trust -> listener updates workspace to ok: true
    vscodeMockState.isTrusted = true;
    for (const listener of vscodeMockState.trustListeners) {
      listener();
    }

    const trustedSnap = view.postedMessages
      .filter(
        (m): m is { type: 'state_snapshot'; state: SessionStateSnapshot } =>
          m.type === 'state_snapshot',
      )
      .pop()!;
    expect(trustedSnap.state.workspace).toEqual({
      ok: true,
      workspaceName: 'projectA',
      isMultiRoot: false,
    });
    expect(trustedSnap.state.hasApiKey).toBe(false);

    // Run takt.setApiKey command -> stores in SecretStorage & updates snapshot without leaking key
    const secretApiKey = 'AIzaSecretFromInputBox';
    vscodeMockState.inputBoxResult = `  ${secretApiKey}  `;
    await vscodeMockState.commandHandlers.get('takt.setApiKey')!();
    expect(vscodeMockState.secretsMap.get(GEMINI_API_KEY_SECRET)).toBe(
      secretApiKey,
    );

    const afterSetSnap = view.postedMessages
      .filter(
        (m): m is { type: 'state_snapshot'; state: SessionStateSnapshot } =>
          m.type === 'state_snapshot',
      )
      .pop()!;
    expect(afterSetSnap.state.hasApiKey).toBe(true);
    expect(JSON.stringify(afterSetSnap)).not.toContain(secretApiKey);

    // Change workspace folder -> resets session epoch cleanly
    const epochBeforeFolderChange = afterSetSnap.state.sessionEpoch;
    vscodeMockState.workspaceFolders = [
      { uri: makeFakeUri(dirB), name: 'projectB' },
    ];
    for (const listener of vscodeMockState.folderListeners) {
      listener();
    }
    const afterFolderSnap = view.postedMessages
      .filter(
        (m): m is { type: 'state_snapshot'; state: SessionStateSnapshot } =>
          m.type === 'state_snapshot',
      )
      .pop()!;
    expect(afterFolderSnap.state.sessionEpoch).toBeGreaterThan(
      epochBeforeFolderChange,
    );
    expect(afterFolderSnap.state.workspace).toEqual({
      ok: true,
      workspaceName: 'projectB',
      isMultiRoot: false,
    });

    // Run takt.focusChat -> focuses takt.chatView
    await vscodeMockState.commandHandlers.get('takt.focusChat')!();
    expect(vscodeMockState.executedCommands).toContain(
      `${TAKT_CHAT_VIEW_ID}.focus`,
    );

    // Run takt.clearApiKey -> clears SecretStorage
    await vscodeMockState.commandHandlers.get('takt.clearApiKey')!();
    expect(vscodeMockState.secretsMap.has(GEMINI_API_KEY_SECRET)).toBe(false);

    deactivate();
    for (const sub of subscriptions) {
      sub.dispose();
    }
  });
});
