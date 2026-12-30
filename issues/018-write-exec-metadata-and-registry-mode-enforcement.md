# Issue 018: Write/Exec Tool Metadata & `ToolRegistry` Dual Mode Enforcement

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 013

## Goal
Annotate `write_file` (`'write'`) and `run_command` (`'exec'`) with capabilities, and implement execution-mode filtering and execution enforcement in `ToolRegistry`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-modes-and-stdin-pipe.md`
- `src/types.ts`
- `src/tools/write-file.ts`
- `src/tools/run-command.ts`
- `src/tools/registry.ts`
- `tests/tools.test.ts`

## Target Files (Create / Modify)
- `src/tools/write-file.ts`
- `src/tools/run-command.ts`
- `src/tools/registry.ts`
- `tests/tools.test.ts`

## Non-Goals
- Do not modify `src/types.ts`, `src/core/agent-loop.ts`, or `src/cli.ts`.

## Requirements
- Annotate `writeFileTool` with `capability: 'write'` and `runCommandTool` with `capability: 'exec'`.
- In `src/tools/registry.ts`:
  - Export `isCapabilityAllowed(capability: ToolCapability, mode: ExecutionMode): boolean`:
    - `'default'` -> `'read' | 'write' | 'exec' | 'network'`
    - `'no-exec'` -> `'read' | 'write' | 'network'` (blocks `'exec'`)
    - `'readonly'` -> `'read'` (blocks `'write'`, `'exec'`, `'network'`)
  - Add optional 3rd constructor parameter `mode: ExecutionMode = 'default'` to `ToolRegistry` (backward-compatible).
  - Add `getMode(): ExecutionMode`, `setMode(mode: ExecutionMode): void`, and `isAllowed(tool: Tool): boolean` (fails closed if `tool.capability` is undefined or disallowed).
  - `getDefinitions()` returns ONLY definitions for tools where `this.isAllowed(tool)` is true.
  - `execute(name, args, ctx)` checks `this.isAllowed(tool)` and returns `{ ok: false, output: 'Error: Tool "<name>" (capability: <cap>) is disabled in "<mode>" mode.', truncated: false }` when blocked.
- Update any mock `Tool` literals in `tests/tools.test.ts` to declare `capability`, and add tests for `isCapabilityAllowed`, `getDefinitions()`, `execute()`, and `setMode()` across `default`, `no-exec`, and `readonly` modes (including `'network'` blocked in `readonly`).

## Acceptance Criteria
- [x] `writeFileTool` has `capability: 'write'` and `runCommandTool` has `capability: 'exec'`
- [x] `ToolRegistry` filters `getDefinitions()` and rejects blocked calls in `execute()` across all 3 modes
- [x] `'network'` capability is blocked in `'readonly'` mode and allowed in `'default'`/`'no-exec'`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
