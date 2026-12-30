# Issue 020: Required `Tool.capability` & `AgentLoop` Mode-Precedence Guard

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 015, 016, 017, 018, 019

## Goal
Tighten `Tool.capability` from optional to required in `src/types.ts` for compile-time safety across all tools, and update `AgentLoop.executeSingleCall` so mode-blocked tools fail immediately without invoking `confirm` (even when `autoApprove` / `-y` is enabled).

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-modes-and-stdin-pipe.md`
- `src/types.ts`
- `src/tools/registry.ts`
- `src/core/agent-loop.ts`
- `tests/agent-loop.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/core/agent-loop.ts`
- `tests/agent-loop.test.ts`

## Non-Goals
- Do not modify `src/cli.ts`, `src/ui/renderer.ts`, or `src/core/token-tracker.ts`.

## Requirements
- In `src/types.ts`: change `capability?: ToolCapability;` on `Tool` to required `capability: ToolCapability;`.
- In `src/core/agent-loop.ts`: in `executeSingleCall`, check `tool && this.registry.isAllowed(tool) && tool.requiresConfirmation` before calling `this.confirm(call.name, call.args)` so disallowed tools never invoke `confirm` and instead return `ToolRegistry.execute()`'s mode-disabled error directly.
- In `tests/agent-loop.test.ts`: annotate all mock `Tool` literals with `capability`, and add unit tests proving `readonly` and `no-exec` modes block disallowed tools WITHOUT calling `confirm` and ALWAYS take precedence even when `confirm` returns `true` (`-y` / `autoApprove`).

## Acceptance Criteria
- [x] `Tool.capability` is required in `src/types.ts` and entire codebase typechecks cleanly
- [x] Disallowed tools in `readonly`/`no-exec` never invoke `confirm` and never execute, even with auto-approve `confirm`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
