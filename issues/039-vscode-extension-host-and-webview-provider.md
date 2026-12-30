# Issue 039: Extension Host Activation, `SecretStorage`, Webview Provider & Status Bar

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 038

## Goal
Wire the VS Code Extension Host activation (`SecretStorage`, trust/folder listeners, commands), strict CSP + nonce `WebviewViewProvider`, and Status Bar indicator cleanly around `TaktSessionController`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-vscode-extension.md`
- `extensions/vscode/package.json`
- `extensions/vscode/src/protocol.ts`
- `extensions/vscode/src/workspace-guard.ts`
- `extensions/vscode/src/session-controller.ts`

## Target Files (Create / Modify)
- `extensions/vscode/src/extension.ts`
- `extensions/vscode/src/webview-provider.ts`
- `extensions/vscode/src/status-bar.ts`
- `extensions/vscode/tests/webview-provider.test.ts`

## Non-Goals
- Do not write Webview browser DOM logic here (handled in Issue 040).
- Do not auto-read workspace `.env` files for API keys or expose API keys to Webview HTML/messages.

## Requirements
- **`extensions/vscode/src/extension.ts`**:
  - `activate(context)` wires `vscode.SecretStorage` (`takt.geminiApiKey`) with `takt.setApiKey` (`showInputBox({ password: true })`), `takt.clearApiKey`, and `takt.focusChat`.
  - Subscribes to `vscode.workspace.onDidGrantWorkspaceTrust`, `vscode.workspace.onDidChangeWorkspaceFolders` (resetting session + denying pending confirms if `workspaceFolders[0]` changes/disappears), and `vscode.workspace.onDidChangeConfiguration`.
  - Disposes controller cleanly in `deactivate()` / `context.subscriptions`.
- **`extensions/vscode/src/webview-provider.ts`**:
  - Implements `vscode.WebviewViewProvider` for `takt.chatView` with `retainContextWhenHidden: false`.
  - Sets `webview.options = { enableScripts: true, localResourceRoots: [joinPath(extensionUri, 'dist'), joinPath(extensionUri, 'media')] }`.
  - Generates per-render cryptographic nonce (`crypto.randomBytes(16).toString('base64')`) and enforces strict CSP:
    `default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource}; script-src 'nonce-${nonce}';` (zero `unsafe-inline`, zero `unsafe-eval`, zero API key in HTML).
  - Replays `state_snapshot` (including active `pendingConfirmations`) whenever the Webview resolves or regains visibility — NEVER denying pending confirmations on hide.
  - Routes `onDidReceiveMessage` strictly through `parseWebviewMessage(raw)` before forwarding to controller.
- **`extensions/vscode/src/status-bar.ts`**:
  - Pure formatter + thin VS Code adapter rendering `Takt: <pct>% · <mode>` (e.g., `Takt: 12% · readonly`), clicking focuses `takt.chatView`.
- **`extensions/vscode/tests/webview-provider.test.ts`**:
  - Offline Vitest tests (using minimal injected/mocked `vscode` surface) verifying `localResourceRoots` restriction, strict CSP + unique cryptographic nonces, absence of `unsafe-inline` and API keys in HTML, `state_snapshot` replay on reveal without denying pending confirms on hide, and status bar formatting.

## Acceptance Criteria
- [ ] `SecretStorage` (`takt.geminiApiKey`) used exclusively; zero `.env` auto-reads and zero API keys in HTML/messages
- [ ] `localResourceRoots` restricted to `[dist, media]` and strict per-render nonce CSP enforced
- [ ] Pending confirmations survive hide and replay on reveal; trust/folder listeners reset cleanly
- [ ] Extension `typecheck` and `test` pass offline
