# Issue 011: Zero-Dep CLI UI Layer (`terminal.ts`, `renderer.ts`, `spinner.ts`)

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Create Takt's minimal, zero-dependency CLI presentation layer under `src/ui/` providing TTY/color/Unicode capability detection, terminal escape sanitization, open-right left-bar structured formatting, and a `stderr` TTY-only spinner.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-cli-ui-ux.md`
- `src/types.ts`
- `src/core/agent-loop.ts`
- `src/core/token-tracker.ts`

## Target Files (Create / Modify)
- `src/ui/terminal.ts`
- `src/ui/renderer.ts`
- `src/ui/spinner.ts`
- `tests/terminal.test.ts`
- `tests/ui.test.ts`

## Non-Goals
- Do not modify `src/cli.ts`, `src/config.ts`, `src/types.ts`, or `src/core/*`.
- Do not add any npm dependencies (`chalk`, `ora`, `boxen`, `ink`, etc.).
- Do not implement closed right-bordered boxes, block progress bars, alternate screen buffers, or Markdown rendering.

## Requirements
- **`src/ui/terminal.ts`**:
  - Define `TerminalCapabilities`: `{ isTTY: boolean; stderrIsTTY: boolean; colorEnabled: boolean; unicodeEnabled: boolean; columns: number }`.
  - Implement `detectTerminalCapabilities(options)`:
    - Strict color precedence: `noColor` (`false`) > non-empty `NO_COLOR` (`false`) > `FORCE_COLOR` not `'0'`/`'false'` (`true`) > `isTTY`.
    - Injectable `platform?: NodeJS.Platform`: on `'win32'`, `unicodeEnabled = isTTY && (Boolean(env.WT_SESSION) || env.TERM_PROGRAM === 'vscode' || (Boolean(env.TERM) && env.TERM !== 'dumb'))`; on non-`'win32'`, `unicodeEnabled = isTTY && env.TERM !== 'dumb'`.
    - Clamp `columns` to `[60, 100]` (default `80`).
  - Export 16-color semantic style helpers (`brand`, `muted`, `ok`, `warn`, `danger`) that return input unchanged when `colorEnabled === false`, plus Unicode/ASCII symbol sets (`bar`, `rule`, `call`, `ok`, `error`, `warn`, `spinnerFrames`).
  - Export `sanitizeTerminalText(text: string, options?: { preserveNewlines?: boolean }): string`: strips ANSI CSI, OSC, and standalone ESC sequences, and replaces C0/C1 control chars (`\r`, `\x00-\x1f`, `\x7f-\x9f`). Default collapses whitespace/newlines for single-line previews; when `preserveNewlines: true`, normalizes `\r\n`/`\r` and preserves `\n` so multi-line commands stay unambiguous.
- **`src/ui/renderer.ts`**:
  - Pure formatting functions driven by `TerminalCapabilities` using open-right left-bar callouts (`┃` / `|`, never closed right borders):
    - Startup banner (version, model, workspace basename, token budget, REPL command hints) — with clean plain-text variant when `colorEnabled === false`.
    - Tool call formatter: sanitizes args; for `write_file`, redacts `content` to `"<N lines, M bytes>"` (`Buffer.byteLength(content, 'utf8')`). Plain mode keeps `[tool] <name>(...)`.
    - Tool result formatter: generic `ok` / `error`, optional `(truncated)`, and sanitized preview capped at 120 chars. Plain mode keeps `[tool] <name> -> ...`.
    - Danger confirmation card formatter:
      - `write_file`: sanitized `path` and `N lines (M bytes)` summary (never dumps raw content).
      - `run_command`: **complete** sanitized `command` (never truncated at 120 chars; preserves explicit newlines and wraps long lines cleanly across left-bar lines using `columns`) plus `timeoutMs` if provided.
      - Generic fallback for other mutating tools: sanitized compact args.
      - Separate prompt line formatter: `Approve <toolName>? [y/N]: ` (styled in TTY) / `[confirm] Approve <toolName>? [y/N]: ` (plain).
    - Turn footer formatter: computes `percent = budget > 0 ? Math.round((sessionTotal / budget) * 100) : 0` directly; includes `steps: <s>/<max>`, turn `in`/`out`, session `total/budget` with numeric `(<pct>%)` (yellow `>= 80%`, red `>= 100%`), and `stopped: <stopReason>` warning when `stopReason !== 'completed'`. Plain mode formats `[tokens: in=..., out=..., session=... / ... (<pct>%) | steps: <s>/<max>]` (plus ` | stopped: <reason>` when abnormal).
    - Error and unknown-command hint formatters.
- **`src/ui/spinner.ts`**:
  - `Spinner` class writing exclusively to `stderr` when `stderrIsTTY === true` (strict no-op otherwise).
  - Displays `<frame> Thinking... (step <s>/<max> · <elapsed>s)` at 100ms intervals, calls `timer.unref?.()` so it never blocks process exit, and clears the line (`\r\x1b[2K`) on `stop()`.
  - Supports injectable `write`, `now`, `setInterval`, `clearInterval` for deterministic unit testing.
- Add comprehensive offline unit tests in `tests/terminal.test.ts` and `tests/ui.test.ts` (color precedence, Windows PowerShell 5.1 vs WT/VSCode Unicode fallback, ANSI/CR injection sanitization, `write_file` redaction, full wrapped/multi-line `run_command` confirm card, turn footer thresholds, spinner start/stop/no-op/unref).

## Acceptance Criteria
- [x] Zero new runtime dependencies in `package.json`
- [x] `sanitizeTerminalText` neutralizes CSI, OSC, standalone ESC, and `\r`/control-character spoofing
- [x] `run_command` confirm card renders the complete sanitized command (including multi-line commands) without truncation
- [x] `write_file.content` is redacted to line/byte summary in both tool-call and confirm formatters
- [x] `win32` without `WT_SESSION`/`TERM_PROGRAM=vscode`/`TERM` falls back to ASCII symbols & spinner frames
- [x] `Spinner` is a strict no-op when `stderrIsTTY === false` and calls `unref?.()` on its timer
- [x] `npm run typecheck` passes
- [x] `npm test` passes
