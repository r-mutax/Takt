# Issue 013: Mode Types, `--mode` CLI Flag & Read-Tool Capability Metadata

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Define `ExecutionMode` and `ToolCapability` contracts in `src/types.ts`, add `--mode <default|no-exec|readonly>` parsing in `src/config.ts`, and annotate `list_files` and `read_file` with `capability: 'read'`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-modes-and-stdin-pipe.md`
- `src/types.ts`
- `src/config.ts`
- `src/tools/list-files.ts`
- `src/tools/read-file.ts`
- `tests/config.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/config.ts`
- `src/tools/list-files.ts`
- `src/tools/read-file.ts`
- `tests/config.test.ts`

## Non-Goals
- Do not make `Tool.capability` required yet (staged as `capability?: ToolCapability` here and tightened to required in Issue 020 after all tools and test mocks are annotated).
- Do not add `--readonly`/`--no-exec` aliases or `TAKT_MODE` env var.
- Do not modify `ToolRegistry`, `AgentLoop`, or `src/cli.ts`.

## Requirements
- In `src/types.ts`:
  - Export `ExecutionMode = 'default' | 'no-exec' | 'readonly'`.
  - Export `ToolCapability = 'read' | 'write' | 'exec' | 'network'`.
  - Add transitional optional `capability?: ToolCapability;` to `Tool`.
  - Add `mode: ExecutionMode;` to `TaktConfig`.
- In `src/config.ts`:
  - Default `config.mode` to `'default'`.
  - Parse `--mode <value>` and `--mode=<value>` via a `parseExecutionMode` helper validating against `'default' | 'no-exec' | 'readonly'`, throwing a descriptive error listing valid modes on invalid values.
- In `src/tools/list-files.ts` and `src/tools/read-file.ts`:
  - Add `capability: 'read'` to `listFilesTool` and `readFileTool`.
- Add unit tests in `tests/config.test.ts` for default mode, `--mode readonly`, `--mode=no-exec`, `--mode default`, and invalid/missing values.

## Acceptance Criteria
- [x] `ExecutionMode` and `ToolCapability` exported from `src/types.ts`; `TaktConfig.mode` defaults to `'default'`
- [x] `--mode` and `--mode=` parse valid modes and throw clear errors on invalid values
- [x] `listFilesTool` and `readFileTool` declare `capability: 'read'`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
