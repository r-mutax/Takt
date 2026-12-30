import crypto from 'node:crypto';
import type * as vscode from 'vscode';
import {
  parseWebviewMessage,
  type HostToWebviewMessage,
} from './protocol.js';
import type { TaktSessionController } from './session-controller.js';

export const TAKT_CHAT_VIEW_ID = 'takt.chatView';

export const WEBVIEW_VIEW_REGISTRATION_OPTIONS = {
  webviewOptions: {
    retainContextWhenHidden: false,
  },
} as const;

/** URI path-joining helper matching vscode.Uri.joinPath. */
export type UriJoinPath = (
  base: vscode.Uri,
  ...pathSegments: string[]
) => vscode.Uri;

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Generates a per-render 128-bit cryptographic nonce for Webview CSP. */
export function generateWebviewNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

/** Builds the strict CSP header string with zero unsafe-inline or unsafe-eval. */
export function buildWebviewCsp(cspSource: string, nonce: string): string {
  return `default-src 'none'; style-src ${cspSource}; img-src ${cspSource}; script-src 'nonce-${nonce}';`;
}

/**
 * Renders the Webview HTML shell for Takt's sidebar chat view.
 * Contains only asset URIs, strict CSP, cryptographic nonce, and `#app` mount point.
 */
export function buildWebviewHtml(params: {
  cspSource: string;
  styleUri: string;
  scriptUri: string;
  nonce: string;
}): string {
  const csp = escapeHtmlAttr(buildWebviewCsp(params.cspSource, params.nonce));
  const styleHref = escapeHtmlAttr(params.styleUri);
  const scriptSrc = escapeHtmlAttr(params.scriptUri);
  const nonceAttr = escapeHtmlAttr(params.nonce);

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
    `    <link rel="stylesheet" href="${styleHref}" />`,
    '    <title>Takt</title>',
    '  </head>',
    '  <body>',
    '    <div id="app"></div>',
    `    <script nonce="${nonceAttr}" src="${scriptSrc}"></script>`,
    '  </body>',
    '</html>',
  ].join('\n');
}

/**
 * Sidebar WebviewViewProvider for `takt.chatView`.
 * Enforces strict `[dist, media]` resource roots, per-render nonce CSP,
 * strict incoming message validation, and hide-surviving state replay.
 */
export class TaktWebviewViewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private readonly extensionUri: vscode.Uri;
  private readonly controller: TaktSessionController;
  private readonly joinPath: UriJoinPath;

  private currentView: vscode.WebviewView | undefined;
  private viewDisposables: vscode.Disposable[] = [];
  private disposed = false;

  constructor(
    extensionUri: vscode.Uri,
    controller: TaktSessionController,
    joinPath: UriJoinPath,
  ) {
    this.extensionUri = extensionUri;
    this.controller = controller;
    this.joinPath = joinPath;
  }

  /** Resolves the Webview view, applies CSP/resource restrictions, and replays state. */
  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    if (this.disposed) {
      return;
    }

    this.disposeViewListeners();
    this.currentView = webviewView;

    const { webview } = webviewView;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        this.joinPath(this.extensionUri, 'dist'),
        this.joinPath(this.extensionUri, 'media'),
      ],
    };

    const styleUri = webview.asWebviewUri(
      this.joinPath(this.extensionUri, 'media', 'webview.css'),
    );
    const scriptUri = webview.asWebviewUri(
      this.joinPath(this.extensionUri, 'dist', 'webview.js'),
    );
    const nonce = generateWebviewNonce();

    webview.html = buildWebviewHtml({
      cspSource: webview.cspSource,
      styleUri: styleUri.toString(),
      scriptUri: scriptUri.toString(),
      nonce,
    });

    const receiveSub = webview.onDidReceiveMessage((raw: unknown) => {
      const parsed = parseWebviewMessage(raw);
      if (!parsed) {
        return;
      }
      void this.controller.handleWebviewMessage(parsed).catch(() => {});
    });

    const visibilitySub = webviewView.onDidChangeVisibility(() => {
      // Never deny pending confirmations on hide; replay full state when visible again.
      if (webviewView.visible && !this.disposed) {
        this.controller.syncWebview();
      }
    });

    const disposeSub = webviewView.onDidDispose(() => {
      if (this.currentView === webviewView) {
        this.currentView = undefined;
      }
      this.disposeViewListeners();
    });

    this.viewDisposables = [receiveSub, visibilitySub, disposeSub];
    this.controller.syncWebview();
  }

  /** Posts a typed HostToWebviewMessage to the active Webview if resolved. */
  postMessage(message: HostToWebviewMessage): void {
    if (this.disposed || !this.currentView) {
      return;
    }
    void Promise.resolve(this.currentView.webview.postMessage(message)).catch(
      () => {},
    );
  }

  /** Disposes view listeners without mutating session confirmation state. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.currentView = undefined;
    this.disposeViewListeners();
  }

  private disposeViewListeners(): void {
    const subs = this.viewDisposables;
    this.viewDisposables = [];
    for (const sub of subs) {
      sub.dispose();
    }
  }
}
