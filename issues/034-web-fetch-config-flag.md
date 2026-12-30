# Issue 034: Config `--web-fetch` Flag Support

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Add opt-in `webFetch: boolean` (`--web-fetch`, default `false`) configuration support to `TaktConfig` and `loadConfig`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-fetch-tool.md`
- `src/types.ts`
- `src/config.ts`
- `tests/config.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/config.ts`
- `tests/config.test.ts`

## Non-Goals
- Do not modify `src/cli.ts` or register `web_fetch` yet (handled in Issue 035).

## Requirements
- Add `webFetch: boolean;` to `TaktConfig` in `src/types.ts`.
- Default `webFetch` to `false` in `loadConfig` (`src/config.ts`) and set `webFetch = true` when `--web-fetch` is passed.
- Update default config assertions and add `--web-fetch` unit tests in `tests/config.test.ts`.

## Acceptance Criteria
- [ ] `TaktConfig.webFetch` defaults to `false` and is enabled by `--web-fetch`
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
