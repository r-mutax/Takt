# Issue 040: Sidebar Webview UI & Danger Confirmation Cards

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 038

## Goal
Build the framework-free, XSS-proof (`textContent`-only) Sidebar Webview UI and danger confirmation card formatter (`edit_file` diff preview, full `run_command`, full `web_search` query, full `web_fetch` URL, `write_file` summary) and verify the full `esbuild` bundle.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-vscode-extension.md`
- `extensions/vscode/src/protocol.ts`
- `extensions/vscode/src/webview-provider.ts`
- `extensions/vscode/esbuild.mjs`

## Target Files (Create / Modify)
- `extensions/vscode/src/webview/confirm-format.ts`
- `extensions/vscode/src/webview/main.ts`
- `extensions/vscode/media/webview.css`
- `extensions/vscode/media/takt-icon.svg`
- `extensions/vscode/tests/confirm-format.test.ts`

## Non-Goals
- Do not use React/Vue/Svelte or `innerHTML` / `insertAdjacentHTML`.
- Do not add a `/compact` custom focus modal or preset editor UI in v1.

## Requirements
- **`extensions/vscode/src/webview/confirm-format.ts`**:
  - Pure formatter producing structured view models for inline danger confirmation cards:
    - `web_search`: **complete** sanitized query (never truncated at 120 chars).
    - `web_fetch`: **complete** sanitized URL (never truncated at 120 chars).
    - `run_command`: **complete** command string.
    - `edit_file`: target path, bounded before/after diff lines (`-`/`+`), total line counts, and explicit `replaceAll` warning when true.
    - `write_file`: target path + UTF-8 line/byte summary (never dumping full raw content).
- **`extensions/vscode/src/webview/main.ts`**:
  - Builds all DOM strictly with `document.createElement` and `textContent` (**zero `innerHTML` / `insertAdjacentHTML`**).
  - Renders header (workspace basename, token-budget bar `used / budget (%)`, mode selector `default`/`no-exec`/`readonly`, read-only prompt-preset selector, one-click `/compact` & `/clear` buttons), chat timeline (user turns, step status, collapsible tool call/result items, assistant responses with safe fenced code block splitting), inline danger confirmation cards (`Approve` / `Deny` posting `confirm_response`), and input box + `Send`/`Cancel` controls respecting `activeOperation` state.
  - Sends `{ type: 'ready' }` on load to receive `state_snapshot` (including active `pendingConfirmations`).
- **`extensions/vscode/media/webview.css` & `media/takt-icon.svg`**:
  - Clean VS Code theme-variable styling (`--vscode-*`) for light/dark/high-contrast themes and minimal monochrome Activity Bar icon.
- **`extensions/vscode/tests/confirm-format.test.ts`**:
  - Offline unit tests verifying full `web_search` query, full `web_fetch` URL, full `run_command`, bounded `edit_file` diff + `replaceAll` warning, and `write_file` redaction.
- Verify `extensions/vscode` `typecheck`, `test`, and `build` (`dist/extension.js` + `dist/webview.js` bundled cleanly).

## Acceptance Criteria
- [ ] Zero `innerHTML` / `insertAdjacentHTML` in `extensions/vscode/src/webview/main.ts`
- [ ] Confirmation cards preserve full `web_search` query, full `web_fetch` URL, full `run_command`, and bounded `edit_file` diff
- [ ] `extensions/vscode` `typecheck`, `test`, and `build` (`dist/extension.js` + `dist/webview.js`) all pass
