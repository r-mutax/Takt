# Issue 051: REPL `/save` & `/load`, Startup `--resume` Integration & Docs

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 048, 049, 050

## Goal
Integrate `/save [name] [--force]`, `/load [name]`, and `--resume <name>` into `src/cli.ts` with terminal sanitization, token/tool-history safety warnings, and `README.md` documentation.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-session-persistence.md`
- `src/core/session-store.ts`
- `src/core/agent-loop.ts`
- `src/ui/terminal.ts`
- `src/cli.ts`
- `README.md`

## Target Files (Create / Modify)
- `src/cli.ts`
- `tests/cli-session.test.ts`
- `README.md`

## Non-Goals
- Do not add auto-save on exit or auto-restore `--mode`/`--preset`/`--token-budget`/`systemInstruction`.
- Do not make real API calls in tests.

## Requirements
- In `src/cli.ts`:
  - Add `'/save'` and `'/load'` to `SLASH_COMMANDS` and document them in REPL `/help` and `--help` (including `--resume <name>`).
  - `/save [name] [--force]`:
    - Default `name` to `'latest'`; reject empty history (`agent.history.length === 0`); reject overwriting an existing session unless `--force` is passed.
    - Warn recommending `/compact` if serialized size `> 64 KiB` or if history contains raw tool (`function_call` / `function_response`) parts; refuse saves `> 256 KiB`.
  - `/load [name]`:
    - When called with no argument, list saved session names via `listSessionNames` (sanitized with `sanitizeTerminalText`).
    - When called with `<name>`, load and validate via `loadSession`, restore via `agent.restoreHistory(snapshot.history)` (leaving `TokenTracker` unchanged), display sanitized metadata (`savedAt`, `model`, `workspaceName`, message count, saved `usage`, and estimated prompt tokens `Math.ceil(bytes / 4)`), warn recommending `/compact` when estimated tokens exceed 50% of `tokenBudget`, and warn if loaded history contains tool parts while `-y/--yes` is enabled.
  - Startup `--resume <name>`:
    - Load and restore before the first turn (`-p` or REPL); if loading/validation fails, print a clear error and return exit code `1` with **0 LLM calls**.
- Add focused offline tests in `tests/cli-session.test.ts` covering `/save` (empty refusal, default `latest`, conflict without `--force`, overwrite with `--force`, `> 64 KiB` & tool-part warnings), `/load` (list mode, restore + metadata + 50% budget warning + tool-history/`-y` warning), and `--resume` (success in `-p` & REPL, failure exiting `1` with 0 LLM calls).
- Update `README.md` with `--resume`, `/save`, and `/load` documentation.

## Acceptance Criteria
- [x] `/save`, `/load`, and `--resume` work end-to-end with sanitized display, token/safety warnings, and 0 LLM calls on invalid `--resume`
- [x] `README.md` and `--help` document `--resume`, `/save`, and `/load`
- [x] `npm run typecheck`, `npm test`, and `npm run build` pass
