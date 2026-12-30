# Issue 035: CLI `--web-fetch` Opt-In Wiring, Mode Enforcement & Docs

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 033, 034

## Goal
Wire opt-in `--web-fetch` support into `runCli` with offline DI transport injection, confirmation-card integration, `--mode readonly` blocking, `--help` warning, and `README.md` documentation.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-fetch-tool.md`
- `src/cli.ts`
- `src/tools/web-fetch.ts`
- `src/tools/web-fetch-transport.ts`
- `tests/cli.test.ts`
- `README.md`

## Target Files (Create / Modify)
- `src/cli.ts`
- `tests/cli.test.ts`
- `README.md`

## Non-Goals
- Do not enable `--web-fetch` by default or allow `web_fetch` in `--mode readonly`.
- Do not make real network calls in tests.

## Requirements
- In `src/cli.ts`:
  - Import `createWebFetchTool` and `createNodeWebFetchTransport` directly.
  - Add optional `createWebFetchTransport?: () => WebFetchTransport` to `CliIo`.
  - When `config.webFetch === true`, register `createWebFetchTool(io?.createWebFetchTransport ? io.createWebFetchTransport() : createNodeWebFetchTransport())` in `ToolRegistry`. When `false`, omit `web_fetch` completely (zero schema tokens / zero egress).
  - Document `--web-fetch` in `formatHelpText()` with an explicit warning that combining `--web-fetch` with `-y/--yes` auto-approves outbound URL fetches without human URL review.
- Add offline unit tests in `tests/cli.test.ts` covering default omission, `--web-fetch` registration + full-URL confirm card, `--mode readonly --web-fetch --yes` blocking `web_fetch`, and non-TTY piped fail-closed confirmation.
- Update `README.md` with `--web-fetch`, `glob`, and `web_fetch` tool docs (including `-y/--yes` caveat).

## Acceptance Criteria
- [ ] `web_fetch` is registered only when `--web-fetch` is explicitly passed
- [ ] `--mode readonly --web-fetch --yes` blocks `web_fetch` via `'network'` capability enforcement
- [ ] `--help` and `README.md` document `--web-fetch` (with `-y` warning) and `glob`
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
- [ ] `npm run build` passes
