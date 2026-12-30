import * as vscode from 'vscode';
import type { ExecutionMode } from '../../../src/core-api.js';
import {
  DEFAULT_VSCODE_MAX_OUTPUT_CHARS,
  DEFAULT_VSCODE_MAX_STEPS,
  DEFAULT_VSCODE_MODE,
  DEFAULT_VSCODE_MODEL,
  DEFAULT_VSCODE_PRESET,
  DEFAULT_VSCODE_TOKEN_BUDGET,
  TaktSessionController,
  type SessionSettings,
} from './session-controller.js';
import { TaktStatusBar } from './status-bar.js';
import {
  TAKT_CHAT_VIEW_ID,
  TaktWebviewViewProvider,
  WEBVIEW_VIEW_REGISTRATION_OPTIONS,
} from './webview-provider.js';
import type { WorkspaceGuardInput } from './workspace-guard.js';

export const GEMINI_API_KEY_SECRET = 'takt.geminiApiKey';
export const SET_API_KEY_COMMAND = 'takt.setApiKey';
export const CLEAR_API_KEY_COMMAND = 'takt.clearApiKey';
export const FOCUS_CHAT_COMMAND = 'takt.focusChat';

let activeController: TaktSessionController | undefined;

function readWorkspaceGuardInput(): WorkspaceGuardInput {
  const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => ({
    scheme: folder.uri.scheme,
    fsPath: folder.uri.fsPath,
    name: folder.name,
  }));

  return {
    isTrusted: vscode.workspace.isTrusted,
    folders,
  };
}

function readSessionSettings(): Partial<SessionSettings> {
  const config = vscode.workspace.getConfiguration('takt');
  return {
    model: config.get<string>('model', DEFAULT_VSCODE_MODEL),
    mode: config.get<ExecutionMode>('mode', DEFAULT_VSCODE_MODE),
    preset: config.get<string>('preset', DEFAULT_VSCODE_PRESET),
    tokenBudget: config.get<number>(
      'tokenBudget',
      DEFAULT_VSCODE_TOKEN_BUDGET,
    ),
    maxSteps: config.get<number>('maxSteps', DEFAULT_VSCODE_MAX_STEPS),
    maxOutputChars: config.get<number>(
      'maxOutputChars',
      DEFAULT_VSCODE_MAX_OUTPUT_CHARS,
    ),
    noContext: config.get<boolean>('noContext', false),
    enableWebSearch: config.get<boolean>('enableWebSearch', false),
    enableWebFetch: config.get<boolean>('enableWebFetch', false),
  };
}

/** Activates the Takt VS Code extension and registers commands, views, and listeners. */
export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const statusBar = new TaktStatusBar(
    vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100),
  );

  let provider: TaktWebviewViewProvider | undefined;

  const controller = new TaktSessionController({
    secrets: {
      getApiKey: () =>
        Promise.resolve(context.secrets.get(GEMINI_API_KEY_SECRET)),
    },
    ui: {
      postMessage: (message) => {
        provider?.postMessage(message);
      },
      updateStatusBar: (snapshot) => {
        statusBar.update(snapshot);
      },
    },
    workspace: readWorkspaceGuardInput(),
    settings: readSessionSettings(),
  });

  activeController = controller;
  provider = new TaktWebviewViewProvider(
    context.extensionUri,
    controller,
    vscode.Uri.joinPath,
  );

  const setApiKeyCmd = vscode.commands.registerCommand(
    SET_API_KEY_COMMAND,
    async () => {
      const raw = await vscode.window.showInputBox({
        title: 'Takt: Set Gemini API Key',
        prompt:
          'Enter your Gemini API key (stored securely in VS Code SecretStorage)',
        password: true,
        ignoreFocusOut: true,
        validateInput: (value) =>
          value.trim().length === 0 ? 'Gemini API key cannot be empty.' : undefined,
      });

      if (raw === undefined) {
        return;
      }

      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        return;
      }

      await context.secrets.store(GEMINI_API_KEY_SECRET, trimmed);
      await controller.notifyApiKeyChanged();
      void vscode.window.showInformationMessage(
        'Takt: Gemini API key saved to SecretStorage.',
      );
    },
  );

  const clearApiKeyCmd = vscode.commands.registerCommand(
    CLEAR_API_KEY_COMMAND,
    async () => {
      await context.secrets.delete(GEMINI_API_KEY_SECRET);
      await controller.notifyApiKeyChanged();
      void vscode.window.showInformationMessage(
        'Takt: Gemini API key cleared from SecretStorage.',
      );
    },
  );

  const focusChatCmd = vscode.commands.registerCommand(
    FOCUS_CHAT_COMMAND,
    async () => {
      await vscode.commands.executeCommand(`${TAKT_CHAT_VIEW_ID}.focus`);
    },
  );

  const viewRegistration = vscode.window.registerWebviewViewProvider(
    TAKT_CHAT_VIEW_ID,
    provider,
    WEBVIEW_VIEW_REGISTRATION_OPTIONS,
  );

  const secretChangeSub = context.secrets.onDidChange((event) => {
    if (event.key === GEMINI_API_KEY_SECRET) {
      void controller.notifyApiKeyChanged();
    }
  });

  const trustSub = vscode.workspace.onDidGrantWorkspaceTrust(() => {
    controller.updateWorkspace(readWorkspaceGuardInput());
  });

  const foldersSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    controller.updateWorkspace(readWorkspaceGuardInput());
  });

  const configSub = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('takt')) {
      controller.updateSettings(readSessionSettings());
    }
  });

  context.subscriptions.push(
    statusBar,
    provider,
    controller,
    viewRegistration,
    setApiKeyCmd,
    clearApiKeyCmd,
    focusChatCmd,
    secretChangeSub,
    trustSub,
    foldersSub,
    configSub,
  );

  await controller.initialize();
}

/** Deactivates the Takt VS Code extension and disposes the active controller. */
export function deactivate(): void {
  activeController?.dispose();
  activeController = undefined;
}
