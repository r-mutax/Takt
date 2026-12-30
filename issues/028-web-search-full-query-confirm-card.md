# Issue 028: Full-Query `web_search` Confirmation Card in Renderer

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 024

## Goal
Add an explicit `web_search` confirmation card branch in `src/ui/renderer.ts` displaying the complete sanitized search query wrapped across left-bar lines (never truncated at 120 chars) to prevent hidden query exfiltration.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-search-tool.md`
- `src/ui/renderer.ts`
- `tests/ui.test.ts`

## Target Files (Create / Modify)
- `src/ui/renderer.ts`
- `tests/ui.test.ts`

## Non-Goals
- Do not modify `src/cli.ts`, `src/config.ts`, or `src/tools/web-search.ts`.

## Requirements
- In `formatConfirmCard()` (`src/ui/renderer.ts`), add an explicit `toolName === 'web_search'` branch (mirroring `run_command`):
  - Extract `args.query` (if string); sanitize with `sanitizeTerminalText(rawQuery, { preserveNewlines: true })` and wrap across left-bar lines to `caps.columns` without `120`-char truncation so the complete query (up to `400` chars) is always visible before approval.
  - Fall back to generic sanitized compact args if `args.query` is non-string.
  - Support both TTY colored left-bar (`┃`) and plain-text (`|`) modes cleanly.
- Add unit tests in `tests/ui.test.ts` covering 300–400 char `web_search` queries (verifying full query tail is visible), ANSI/control-char sanitization, and plain-text fallback.

## Acceptance Criteria
- [x] `formatConfirmCard('web_search', { query })` renders the complete sanitized query wrapped to `columns` with zero 120-char truncation
- [x] ANSI/CR injection in `query` is neutralized
- [x] `npm run typecheck` passes
- [x] `npm test` passes
