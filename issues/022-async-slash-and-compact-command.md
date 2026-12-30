# Issue 022: Async `handleSlashCommand` & `/compact [focus]` REPL Wiring

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 015

## Goal
Convert `handleSlashCommand` to `async` backed by `SLASH_COMMANDS` (including `'/compact'`), wire `/compact [focus]` into the REPL with full error recovery and budget feedback, and update `tests/cli.test.ts`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-session-compaction.md`
- `src/cli.ts`
- `src/core/agent-loop.ts`
- `tests/cli.test.ts`

## Target Files (Create / Modify)
- `src/cli.ts`
- `tests/cli.test.ts`

## Non-Goals
- Do not modify `src/core/agent-loop.ts`, `src/ui/renderer.ts`, or `README.md` (README updated in Issue 027/030).
- Do not add automatic compaction or `-p` one-shot compaction.

## Requirements
- Add `'/compact'` to `SLASH_COMMANDS` (`['/help', '/usage', '/clear', '/compact', '/exit', '/quit'] as const`) so `slashCompleter` and typo suggestions include `/compact`.
- Convert `handleSlashCommand(input, deps)` to `async` (`Promise<'handled' | 'exit' | 'not_command'>`) and add optional `writeErr?: (s: string) => void` to `SlashCommandDeps` (defaulting to `deps.write`).
- Preserve leading-space literal escape (`!input.startsWith(' ')`): `" /compact ..."` returns `'not_command'`.
- Match `/compact` on strict whitespace boundary (`trimmed === '/compact' || /^\/compact\s+/.test(trimmed)`); extract optional trimmed `focus` (`undefined` if omitted). Inputs like `/compaction` fall through to the unknown `/...` guard and suggest `/compact`.
- Handle all 4 `CompactResult.reason` outcomes + errors cleanly:
  - `'compacted'`: `Compacted ${prev} messages into ${curr} summary messages.\n` + `[tokens: ${tracker.formatTurnSummary(usage)}]\n` (+ warning if `tracker.isOverBudget()`).
  - `'empty'`: `Nothing to compact (conversation history is empty).\n`.
  - `'token_budget'`: `Cannot compact: token budget exceeded (${tracker.formatSummary()}).\n`.
  - `'empty_summary'`: `Compaction skipped: model returned an empty summary; history preserved.\n` + `[tokens: ...]\n` (+ warning if `tracker.isOverBudget()`).
  - Thrown error: write formatted error to `deps.writeErr ?? deps.write` and return `'handled'` so REPL stays alive.
- Update `formatHelpText()` and `formatReplHelp()` to document `/compact [focus]`.
- Update existing `tests/cli.test.ts` `handleSlashCommand` calls to `await` and add thorough tests for `/compact`, `/compact <focus>`, `" /compact"` escape, `/compaction` guard, Tab completion, all 4 reasons, post-compaction budget warning, and error recovery.

## Acceptance Criteria
- [x] `handleSlashCommand` is `async` and unified with `SLASH_COMMANDS` and `slashCompleter`
- [x] `/compact [focus]` handles all 4 `CompactResult.reason` outcomes and thrown errors without crashing the REPL
- [x] `" /compact"` passes through literally while `/compaction` is caught locally
- [x] `npm run typecheck` passes
- [x] `npm test` passes
