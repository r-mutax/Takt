# Issue 012: CLI UI Wiring, Unknown `/...` Guard & Readline Tab Completion

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 010, 011

## Goal
Wire the terminal capabilities, structured renderer, TTY-only spinner, `--version`/`--no-color` flags, unknown `/...` slash-command guard, and `readline` Tab completion into `src/cli.ts`, updating unit tests and `README.md`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-cli-ui-ux.md`
- `src/cli.ts`
- `src/config.ts`
- `src/ui/terminal.ts`
- `src/ui/renderer.ts`
- `src/ui/spinner.ts`
- `tests/cli.test.ts`
- `README.md`

## Target Files (Create / Modify)
- `src/cli.ts`
- `tests/cli.test.ts`
- `README.md`

## Non-Goals
- Do not add multi-line raw-mode editing or persistent REPL history files.
- Do not add streaming LLM output or new agent tools.

## Requirements
- Extend `CliIo` in `src/cli.ts` with optional `isTTY?: boolean`, `stderrIsTTY?: boolean`, `columns?: number`. When `io?.stdout` is mocked and `io?.isTTY` is omitted, default `isTTY` to `false` (same for `io?.stderr` -> `stderrIsTTY = false`) so tests stay deterministic and plain-text by default.
- Handle `config.showVersion`: print `takt <version>\n` using `getPackageVersion()` and exit `0` before checking `GEMINI_API_KEY`.
- Update `formatHelpText()` to document `--no-color` and `-v, --version`.
- Wire `detectTerminalCapabilities`, `renderer`, and `Spinner` into `runCli`:
  - Connect `AgentLoopCallbacks` (`onLlmStart`, `onLlmEnd`, `onToolCall`, `onToolResult`) and ensure `spinner.stop()` runs before `onToolCall`, confirmation prompts, answers, and errors (also in `finally`).
  - Render danger confirmation card before `askLine(...)` in interactive confirmation mode, keeping safe default `N` on empty input or `null`/EOF.
  - Render turn footer with `steps`, `stopReason`, and token usage in both REPL and `-p` one-shot modes while keeping `-p` stdout clean when piped.
- Define a shared `SLASH_COMMANDS = ['/help', '/usage', '/clear', '/exit', '/quit'] as const` registry:
  - Pass a `completer` to `readline.createInterface` completing `/` prefixes against `SLASH_COMMANDS`.
  - In `handleSlashCommand`: match known commands on `input.trim()`; if `!input.startsWith(' ') && input.trim().startsWith('/')` and unknown, handle locally (never call `loop.runTurn()`) and print an error with closest prefix suggestion (if any) and hint `(type /help, or prefix with a space for a literal prompt)`. If the user prefixes with a space (e.g. `" /etc/hosts"`), return `'not_command'` so it can be sent literally.
- Update `tests/cli.test.ts` for the updated plain-mode `[confirm] Approve ...`, `[tokens: ... | steps: ...]`, and REPL greeting assertions, and add tests for `-v`/`--version`, `--no-color`, TTY-styled rendering, unknown `/...` guard (including leading-space escape), and `slashCompleter`.
- Update `README.md` options table with `--no-color` and `-v, --version`.

## Acceptance Criteria
- [x] `takt --version` and `takt -v` print version and exit `0` without requiring `GEMINI_API_KEY`
- [x] Unknown `/foo` inputs never invoke `llm.generate()`, while `" /foo"` (leading space) passes through as a literal prompt
- [x] `readline` Tab completer completes `/` prefixes from `SLASH_COMMANDS`
- [x] TTY mode renders styled left-bar banner, confirm cards, and footers; non-TTY / `--no-color` emits zero ANSI escape sequences
- [x] `npm run typecheck` passes
- [x] `npm test` passes
- [x] `npm run build` passes
