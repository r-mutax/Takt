# Issue 010: CLI Flags (`--no-color`, `--version`), Version Lookup & `AgentLoop` LLM Hooks

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Add `--no-color` and `-v`/`--version` configuration support with safe `package.json` version resolution, and expose additive LLM lifecycle callbacks (`onLlmStart` / `onLlmEnd`) on `AgentLoop` so the CLI spinner can safely track generation latency.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-cli-ui-ux.md`
- `package.json`
- `src/types.ts`
- `src/config.ts`
- `src/core/agent-loop.ts`
- `tests/config.test.ts`
- `tests/agent-loop.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/config.ts`
- `src/core/agent-loop.ts`
- `tests/config.test.ts`
- `tests/agent-loop.test.ts`

## Non-Goals
- Do not modify `src/cli.ts`, `src/core/token-tracker.ts`, or create files under `src/ui/`.
- Do not change `LlmClient.generate()` to streaming.
- Do not add third-party runtime dependencies.

## Requirements
- Extend `TaktConfig` in `src/types.ts` with `noColor: boolean` and `showVersion: boolean`.
- Update `loadConfig` in `src/config.ts` to parse `--no-color` (`noColor = true`, default `false`) and `-v` / `--version` (`showVersion = true`, default `false`).
- Export `getPackageVersion(): string` from `src/config.ts` resolving `../package.json` via `createRequire(import.meta.url)` (matching both `src/config.ts` under Vitest and `dist/config.js` after `tsc`), returning `'0.0.0'` on read/parse failure without throwing.
- Extend `AgentLoopCallbacks` in `src/core/agent-loop.ts` with optional hooks:
  - `onLlmStart?: (step: number, maxSteps: number) => void`
  - `onLlmEnd?: (step: number) => void`
- In `AgentLoop.runTurn`, invoke `this.callbacks?.onLlmStart?.(step, limit)` immediately before `this.llm.generate(...)` and invoke `this.callbacks?.onLlmEnd?.(step)` inside a `try { ... } finally { ... }` block so rejections still trigger `onLlmEnd`.
- Add focused unit tests in `tests/config.test.ts` (flags, defaults, `getPackageVersion()`) and `tests/agent-loop.test.ts` (`onLlmStart`/`onLlmEnd` call order across multi-step tool calls and error rollback).

## Acceptance Criteria
- [x] `loadConfig` defaults `noColor` and `showVersion` to `false` and sets them on `--no-color`, `-v`, `--version`
- [x] `getPackageVersion()` returns the `package.json` version string (`0.1.0`)
- [x] `AgentLoop` calls `onLlmStart(step, maxSteps)` before each LLM call and `onLlmEnd(step)` in `finally` even when `llm.generate()` rejects
- [x] Strict TypeScript (`no any`), ESM `.js` relative imports, zero real API calls in tests
- [x] `npm run typecheck` passes
- [x] `npm test` passes
