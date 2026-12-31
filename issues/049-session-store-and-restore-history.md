# Issue 049: Session Snapshot Validation, `AgentLoop.restoreHistory` & `session-store` Core

- **Status**: done
- **Model Recommendation**: inherit
- **Depends On**: 045

## Goal
Implement strict session snapshot validation, `AgentLoop.restoreHistory(messages)`, and secure atomic session persistence (`src/core/session-store.ts`) under `<workspaceRoot>/.takt/sessions/<name>.json`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-session-persistence.md`
- `src/types.ts`
- `src/core/agent-loop.ts`
- `src/tools/workspace-path.ts`
- `tests/agent-loop.test.ts`

## Target Files (Create / Modify)
- `src/core/agent-loop.ts`
- `src/core/session-store.ts`
- `tests/agent-loop.test.ts`
- `tests/session-store.test.ts`

## Non-Goals
- Do not implement auto-save, auto-restore, Markdown export, encryption, or `$HOME` cross-project session storage.
- Do not mutate `TokenTracker.budget` or `TokenTracker.cumulative` when restoring history.
- Do not modify `src/cli.ts` or `src/config.ts` here (handled in Issues 050–051).

## Requirements
- In `src/core/agent-loop.ts`:
  - Add `restoreHistory(messages: readonly ConversationMessage[]): void` that validates the history via strict conversation invariants (alternating/valid roles, non-empty parts, no trailing `model` with `function_call`, strict `function_call`/`function_response` pairing) and deep-clones into `this._history` only on success (leaving `_history` unchanged on validation failure).
- In `src/core/session-store.ts`:
  - Export `SessionSnapshot` (`version: 1`, `{ version: 1, savedAt, model, workspaceName, history, usage }`), `validateSessionName`, `resolveSessionPath`, `validateSessionSnapshot`, `saveSession`, `loadSession`, `listSessionNames`, and constants (`MAX_SESSION_BYTES = 256 * 1024`, `WARN_SESSION_BYTES = 64 * 1024`, `MAX_JSON_DEPTH = 32`, `MAX_HISTORY_MESSAGES = 200`, `MAX_PARTS_PER_MESSAGE = 64`).
  - `validateSessionName`: enforce `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/` and reject Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`9`, `LPT1`–`9`, including dotted basenames like `CON.txt`).
  - Verify parent directories `.takt` and `.takt/sessions` segment-by-segment with `lstatSync` to reject symlinks (create directories with mode `0o700`), plus `resolveWorkspacePath` / `resolveContainedPath` / `!isProtectedEnvFile`.
  - On first `.takt/` creation, safely write `.takt/.gitignore` (`*\n`) with `flag: 'wx'` and mode `0o600` (refusing symlinks).
  - Read via `openSync` (`O_NOFOLLOW` when available) + `fstatSync` + bounded byte read (`<= MAX_SESSION_BYTES`).
  - Write non-`--force` with `flag: 'wx'` (`0o600`); write `--force` by rejecting symlinks, writing a temp file with `flag: 'wx'` (`0o600`), and `renameSync` (cleaning up temp file on error and surfacing clear errors for Windows `EPERM`/`EBUSY`).
  - Reject oversized/deeply-nested JSON (`> 256 KiB` or depth `> 32`), `__proto__`/`constructor`/`prototype` keys, `> 200` messages, `> 64` parts/message, invalid `function_call`/`function_response` pairs, trailing `model` `function_call`, and negative/non-safe-integer `usage`. Never persist `apiKey`, `.env`, env vars, or `systemInstruction`.
  - `listSessionNames`: list only `Dirent.isFile()` entries whose stem passes `validateSessionName`.
- Add thorough offline unit tests in `tests/agent-loop.test.ts` and `tests/session-store.test.ts` covering all validation, symlink/TOCTOU, Windows reserved names, atomic overwrite/conflict, depth/size DoS limits, `.takt/.gitignore` creation, and `restoreHistory` rollback guarantee.

## Acceptance Criteria
- [x] `AgentLoop.restoreHistory` validates and deep-clones safely without mutating `_history` on error or altering `TokenTracker`
- [x] `session-store.ts` enforces all size/depth/schema/symlink/Windows-reserved-name/atomic-write invariants
- [x] `npm run typecheck` passes
- [x] `npm test` passes
