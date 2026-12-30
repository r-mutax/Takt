# Issue 025: `AgentLoop` Nested-Tool Token Accounting & Mid-Batch Budget Cutoff

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 023

## Goal
Wire nested-tool token accounting (`remainingTokenBudget` + `result.usage`) into `AgentLoop` with mid-batch budget exhaustion cutoffs that preserve Gemini `functionCall`/`functionResponse` history integrity.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-search-tool.md`
- `src/types.ts`
- `src/core/token-tracker.ts`
- `src/core/agent-loop.ts`
- `tests/agent-loop.test.ts`

## Target Files (Create / Modify)
- `src/core/agent-loop.ts`
- `tests/agent-loop.test.ts`

## Non-Goals
- Do not implement `web_search` or modify `src/cli.ts` / `src/llm/gemini-client.ts`.

## Requirements
- In `AgentLoop.executeSingleCall()`: pass freshly computed `remainingTokenBudget: this.tracker.remaining` in `ToolContext`.
- In `AgentLoop.executeFunctionCalls(calls, turnUsage)`:
  - After each executed call, if `result.usage` is present, record it via `this.tracker.addUsage(result.usage)` and add it into `turnUsage` (do NOT include `usage` in the `function_response` payload sent back to the LLM).
  - If `this.tracker.isOverBudget()` becomes `true` mid-batch, do **not** execute remaining calls in `calls` (no `confirm`, no `registry.execute()`); instead emit synthetic `{ ok: false, output: 'Skipped: token budget exceeded.' }` `function_response` entries (calling `onToolResult` cleanly or recording response) so **every** `functionCall` in the preceding `model` message has a matching `function_response`.
- Immediately **after** pushing `{ role: 'user', parts: functionResponses }` to `this._history` inside `runTurn()`:
  - If `this.tracker.isOverBudget()` is `true`, push a `model` text stop message (`Stopped after tool execution: token budget exceeded (${this.tracker.formatTurnSummary(turnUsage)}).`) and return `{ answer, steps: step, stopReason: 'token_budget', turnUsage, cumulativeUsage: this.tracker.cumulative }` — ending `_history` cleanly on a `model` turn and firing zero extra `llm.generate()` calls.
- Add thorough offline unit tests in `tests/agent-loop.test.ts` covering `remainingTokenBudget` forwarding, nested `result.usage` accumulation into `turnUsage` & `tracker.lastTurn`/`cumulative`, mid-batch synthetic `function_response`s with matching counts, and post-batch `stopReason: 'token_budget'` ending on `model` with zero extra LLM calls.

## Acceptance Criteria
- [x] `remainingTokenBudget` freshly passed per tool call and `result.usage` accumulated via `tracker.addUsage()`
- [x] Mid-batch budget exhaustion emits synthetic `function_response` for every skipped call and never leaves an unanswered `functionCall`
- [x] Turn stops with `stopReason: 'token_budget'` after pushing `functionResponses` + `model` stop message with zero extra LLM steps
- [x] `npm run typecheck` passes
- [x] `npm test` passes
