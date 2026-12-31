# Issue 050: `--resume` CLI Config Parsing & `.takt/` `.gitignore` Entry

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 044

## Goal
Add `--resume <name>` / `--resume=<name>` configuration parsing with strict non-empty validation and ignore `.takt/` in Takt's root `.gitignore`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-session-persistence.md`
- `src/types.ts`
- `src/config.ts`
- `.gitignore`
- `tests/config.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/config.ts`
- `.gitignore`
- `tests/config.test.ts`

## Non-Goals
- Do not wire session loading in `src/cli.ts` here (handled in Issue 051).
- Do not enable automatic session resume by default.

## Requirements
- Add optional `resume?: string` to `TaktConfig` in `src/types.ts`.
- Parse `--resume <name>` and `--resume=<name>` in `src/config.ts`:
  - Reject missing value, empty string (`--resume ""` / `--resume=`), or whitespace-only values immediately with a clear error.
  - Leave `config.resume` `undefined` when not supplied.
- Add `.takt/` to Takt's root `.gitignore`.
- Add unit tests in `tests/config.test.ts` covering default `undefined`, `--resume latest`, `--resume=my-session`, and error throwing on `--resume`, `--resume ""`, `--resume=`, and `--resume "   "`.

## Acceptance Criteria
- [x] `--resume <name>` and `--resume=<name>` parse cleanly and fail fast on missing/empty values
- [x] `.takt/` is listed in root `.gitignore`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
