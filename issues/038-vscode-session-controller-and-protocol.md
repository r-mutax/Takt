# Issue 038: Pure DI `TaktSessionController`, Runtime Protocol Guards & Workspace Guard

- **Status**: done
- **Model Recommendation**: inherit
- **Depends On**: 036, 037

## Goal
Implement the pure, `vscode`-free Extension Host controller (`TaktSessionController`), strict runtime-validated Webview message protocol, and workspace-trust/single-root guard with 100% hermetic offline Vitest coverage.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-vscode-extension.md`
- `src/core-api.ts`
- `extensions/vscode/package.json`
- `extensions/vscode/tsconfig.json`

## Target Files (Create / Modify)
- `extensions/vscode/src/protocol.ts`
- `extensions/vscode/src/workspace-guard.ts`
- `extensions/vscode/src/session-controller.ts`
- `extensions/vscode/tests/session-controller.test.ts`

## Non-Goals
- Do not import `vscode` in any of these 4 files (keep 100% pure DI & testable in Node without Electron).
- Do not add streaming deltas or `AbortSignal` HTTP abort to core `AgentLoop`.

## Requirements
- **`extensions/vscode/src/protocol.ts`**:
  - Define strict discriminated unions `WebviewToHostMessage`, `HostToWebviewMessage`, `StatusBarSnapshot`, `ConfirmationPreview`, and `PendingConfirmationView` (zero `any`).
  - Export `parseWebviewMessage(raw: unknown): WebviewToHostMessage | undefined` with strict runtime type guards:
    - Known `type` (`send_message` | `confirm_response` | `set_mode` | `set_preset` | `compact` | `clear` | `cancel` | `ready`).
    - `send_message.text`: trimmed non-empty string `<= 32_000` chars.
    - `set_mode.mode`: strictly in `'default' | 'no-exec' | 'readonly'`.
    - `set_preset.preset`: non-empty string matching `/^[a-zA-Z0-9._-]+$/`.
    - `confirm_response`: string `requestId` + strict `typeof approved === 'boolean'`.
- **`extensions/vscode/src/workspace-guard.ts`**:
  - Pure evaluation helper accepting `{ isTrusted: boolean; folders: ReadonlyArray<{ scheme: string; fsPath: string; name: string }> }`: rejects untrusted workspaces, empty workspaces, and non-`file:` virtual URIs; returns `{ ok: true, workspaceRoot, workspaceName }` scoped to `folders[0]`.
- **`extensions/vscode/src/session-controller.ts`**:
  - Pure DI ports: `SecretStorePort`, `HostUiPort`, `explicitHomeDir?` (default `''` in tests for 100% hermeticity), `createLlmClient?`, `createWebSearchClient?`, `createWebFetchTransport?`.
  - Conditional tool registration mirroring CLI: `createDefaultTools()`, `createLoadSkillTool(skills)` ONLY when `!noContext && skills.size > 0`, `createWebSearchTool(...)` ONLY when `enableWebSearch === true`, `createWebFetchTool(...)` ONLY when `enableWebFetch === true`.
  - Prompt-only presets (`'default' | 'review' | 'explain'` + `~/.agents/presets/*.md` from `listPresets()`): `setMode` updates `registry.setMode(mode)` in place when `idle`; changing `preset`/`noContext`/`enableWebSearch`/`enableWebFetch` is rejected while busy and rebuilds with a fresh `AgentLoop` + fresh `TokenTracker` when `idle`.
  - Single-flight state machine (`'idle' | 'turn' | 'compact' | 'cancelling'`) + monotonic `sessionEpoch`:
    - `cancel()`: bumps `sessionEpoch`, denies pending confirmations, stays in `'cancelling'` until in-flight promise settles (ignoring stale callbacks), then returns to `'idle'`.
    - `clear()` & workspace reset: bumps `sessionEpoch`, denies pending confirmations, **detaches/discards** old `AgentLoop` + `TokenTracker`, and instantiates fresh `AgentLoop` + `TokenTracker` so unsettled background calls can never corrupt new history or token counts.
  - Confirmation lifecycle: pending confirmations stay **alive** across webview hide and are included in `state_snapshot` (`pendingConfirmations`) for replay on reveal; denied ONLY on `cancel()`, `clear()`, workspace/trust reset, or `dispose()`.
  - `ConfirmationPreview` carries complete `web_search.query`, complete `web_fetch.url`, complete `run_command.command`, bounded `edit_file` target/replacement, and `write_file` path + line/byte summary (never leaking API keys!).
- **`extensions/vscode/tests/session-controller.test.ts`**:
  - 100% hermetic offline Vitest tests covering turns, one-click `/compact`, `/clear` detach during in-flight turn (verifying fresh `AgentLoop` + `TokenTracker`), `cancel()` `'cancelling'` lock, pending confirmations surviving hide & replaying in `state_snapshot`, mode & preset switching, conditional tool registration, malformed message rejection, untrusted/virtual workspace refusal, and zero API key leakage.

## Acceptance Criteria
- [ ] Zero `vscode` imports in `protocol.ts`, `workspace-guard.ts`, and `session-controller.ts`
- [ ] Single-flight concurrency, `clear()` detach (fresh `AgentLoop` + `TokenTracker`), and live confirmations across hide verified in tests
- [ ] All `WebviewToHostMessage` payloads strictly runtime-validated with zero `any`
- [ ] Extension `typecheck` and `test` pass offline
