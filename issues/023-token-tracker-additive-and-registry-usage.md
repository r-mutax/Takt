# Issue 023: `TokenTracker` Additive Accounting & `ToolRegistry` Usage Forwarding

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 020

## Goal
Extend `ToolContext`, `ToolResult`, `TokenTracker`, and `ToolRegistry` so tools performing nested LLM calls (e.g., `web_search`) can inspect remaining token budget and return `TokenUsage` that accumulates cleanly into both cumulative and last-turn stats.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-search-tool.md`
- `src/types.ts`
- `src/core/token-tracker.ts`
- `src/tools/registry.ts`
- `tests/token-tracker.test.ts`
- `tests/tools.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/core/token-tracker.ts`
- `src/tools/registry.ts`
- `tests/token-tracker.test.ts`
- `tests/tools.test.ts`

## Non-Goals
- Do not add `WebSearch*` interfaces to `src/types.ts` (keep them feature-local in `src/tools/web-search.ts`).
- Do not modify `AgentLoop`, `GeminiLlmClient`, or `src/cli.ts`.

## Requirements
- In `src/types.ts`:
  - Add optional `remainingTokenBudget?: number;` to `ToolContext`.
  - Add optional `usage?: TokenUsage;` to `ToolResult`.
- In `src/core/token-tracker.ts`:
  - Add `addUsage(usage: TokenUsage): void` which adds `usage` to **both** `_cumulative` and `_lastTurn` without overwriting `_lastTurn` (preserving existing `record(usage)` overwrite behavior for main step calls).
  - Add `get remaining(): number` returning `Math.max(0, this.budget - this._cumulative.totalTokens)`.
- In `src/tools/registry.ts`:
  - Preserve `result.usage` on the returned `ToolResult` from `ToolRegistry.execute()` when present.
- Add unit tests in `tests/token-tracker.test.ts` (`addUsage`, `remaining`, `record` coexistence) and `tests/tools.test.ts` (`ToolRegistry.execute()` preserving `usage` alongside truncation).

## Acceptance Criteria
- [x] `ToolContext.remainingTokenBudget?` and `ToolResult.usage?` defined in `src/types.ts`
- [x] `TokenTracker.addUsage()` increments `_cumulative` and `_lastTurn` without overwriting; `remaining` clamps at `>= 0`
- [x] `ToolRegistry.execute()` preserves `result.usage` when returned by a tool
- [x] `npm run typecheck` passes
- [x] `npm test` passes
