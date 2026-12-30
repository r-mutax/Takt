# Issue 024: Renderer Mode Badge & CLI `--mode` / REPL `/mode` Wiring

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 020, 021, 022

## Goal
Display the active execution mode in the CLI startup banner and REPL prompt (`takt>` vs `takt[readonly]>` / `takt[no-exec]>`), wire `--mode` into `ToolRegistry`, and add the `/mode [default|no-exec|readonly]` REPL command.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-modes-and-stdin-pipe.md`
- `src/types.ts`
- `src/tools/registry.ts`
- `src/ui/renderer.ts`
- `src/cli.ts`
- `tests/ui.test.ts`
- `tests/cli.test.ts`

## Target Files (Create / Modify)
- `src/ui/renderer.ts`
- `src/cli.ts`
- `tests/ui.test.ts`
- `tests/cli.test.ts`

## Non-Goals
- Do not implement piped stdin ingestion yet (handled in Issue 027).
- Do not implement Tab completion for `/mode` sub-arguments (complete `/mode` only).

## Requirements
- **`src/ui/renderer.ts`**:
  - Add optional `mode?: ExecutionMode` to `StartupBannerParams` (defaults to `'default'`), displaying `mode: <mode>` in both styled left-bar and plain-text banner variants and noting `/mode` in the left-bar command hints.
  - Extend `formatPrompt(caps, mode: ExecutionMode = 'default')`: `'default'` -> unchanged `takt> `; `'readonly'` / `'no-exec'` -> `takt[readonly]> ` / `takt[no-exec]> ` (with `styles.warn` around `[mode]` when `caps.colorEnabled`).
- **`src/cli.ts`**:
  - Pass `config.mode` into `new ToolRegistry(createDefaultTools(), config.maxOutputChars, config.mode)`.
  - Register `'/mode'` in `SLASH_COMMANDS` (`slashCompleter` completes `/mode` only).
  - Add optional `registry?: ToolRegistry` to `SlashCommandDeps` (keeping existing callers/tests working when omitted; pass `registry` in `runCli`).
  - Handle `/mode` in `handleSlashCommand` (preserving `!input.startsWith(' ')` leading-space escape and unknown `/...` guard):
    - `/mode` -> prints current mode and allowed capabilities (`read` / `read, write, network` / `read, write, exec, network`).
    - `/mode <default|no-exec|readonly>` -> calls `registry.setMode(next)` and prints confirmation.
    - `/mode <invalid>` or extra args -> prints valid modes error locally without calling LLM.
  - Pass live `registry.getMode()` to `formatStartupBanner` and `formatPrompt` on each REPL iteration.
  - Update `formatHelpText()` and `formatReplHelp()` with `--mode` and `/mode`.
- Add unit tests in `tests/ui.test.ts` and `tests/cli.test.ts`.

## Acceptance Criteria
- [x] Banner displays `mode` and prompt dynamically shows `takt[readonly]> ` / `takt[no-exec]> ` after `/mode`
- [x] `--mode` and `/mode` enforce capabilities via `ToolRegistry`; invalid `/mode foo` never calls LLM
- [x] Leading-space `" /mode"` literal escape and `/mode` Tab completion work cleanly
- [x] `npm run typecheck` passes
- [x] `npm test` passes
