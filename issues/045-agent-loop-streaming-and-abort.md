# Issue 045: `AgentLoop` Streaming & Cancellation Contract (`stopReason: 'aborted'`)

- **Status**: done
- **Model Recommendation**: inherit
- **Depends On**: 044

## Goal
Wire `onTextDelta` and `AbortSignal` cancellation into `AgentLoop` (`runTurn` and `compactHistory`) with full history rollback, accurate completed-step token accounting, and `'aborted'` footer rendering.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-streaming-and-abort.md`
- `src/types.ts`
- `src/core/agent-loop.ts`
- `src/ui/renderer.ts`
- `tests/agent-loop.test.ts`
- `tests/ui.test.ts`

## Target Files (Create / Modify)
- `src/core/agent-loop.ts`
- `src/ui/renderer.ts`
- `tests/agent-loop.test.ts`
- `tests/ui.test.ts`

## Non-Goals
- Do not add `restoreHistory` here (handled in Issue 049).
- Do not add `readline`, `Spinner`, or `SIGINT` handlers in `src/core/agent-loop.ts`.

## Requirements
- In `src/core/agent-loop.ts`:
  - Add `onTextDelta?: (chunk: string) => void` to `AgentLoopCallbacks`.
  - Add `'aborted'` to `AgentTurnResult['stopReason']` and `CompactResult['reason']`.
  - Extend `runTurn(userInput: string, options?: { signal?: AbortSignal })` and `compactHistory(focus?: string, options?: { signal?: AbortSignal })`.
  - Implement unified `isAbortError(error: unknown, signal?: AbortSignal): boolean` checking `signal?.aborted` as well as `Error` / `DOMException` with `name === 'AbortError'`.
  - Forward `signal` and `onTextDelta` to `llm.generate` during `runTurn` (do NOT pass `onTextDelta` during `compactHistory`). Forward `signal` to `confirm(toolName, args, signal)` and tool execution context (`ToolContext.signal`).
  - Check `signal?.aborted` at every boundary: before each step, after `llm.generate`, before each tool call, immediately after `confirm(...)` (BEFORE checking `!approved` so aborted confirms never record false `'User denied'`), and immediately after `executeSingleCall` (before firing `onToolResult` or adding tool usage).
  - On abort in `runTurn`: roll back `this._history.length = historyStart` (preserving `TokenTracker` records for already-completed LLM steps) and return `{ answer: 'Turn cancelled.', steps, stopReason: 'aborted', turnUsage, cumulativeUsage }` without throwing.
  - On abort in `compactHistory`: leave `_history` untouched and return `{ compacted: false, reason: 'aborted', ... }` without throwing.
- In `src/ui/renderer.ts`:
  - Add `'aborted'` to `TurnFooterParams['stopReason']` and render a clear cancelled footer status.
- Add offline unit tests in `tests/agent-loop.test.ts` and `tests/ui.test.ts` covering `onTextDelta` forwarding, abort before turn / during LLM / during confirm (verifying no false `'User denied'`) / during tool execution (verifying no false `onToolResult`), full history rollback with preserved completed-step token usage, `compactHistory` abort, and `'aborted'` footer rendering.

## Acceptance Criteria
- [x] Aborted turns roll back `_history` cleanly, retain completed-step token counts, and return `stopReason: 'aborted'` without false `'User denied'` or `'onToolResult'` callbacks
- [x] `compactHistory` abort leaves history unchanged and returns `reason: 'aborted'`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
