# Issue 047: `AbortSignal` Propagation in `web_fetch` & Transport

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 044

## Goal
Propagate `ToolContext.signal` into `web_fetch` and `web-fetch-transport` so DNS lookups, redirect hops, and active HTTP/HTTPS streams abort immediately and clean up listeners without leaks.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-streaming-and-abort.md`
- `src/types.ts`
- `src/tools/web-fetch-transport.ts`
- `src/tools/web-fetch.ts`
- `tests/web-fetch-transport.test.ts`
- `tests/web-fetch.test.ts`

## Target Files (Create / Modify)
- `src/tools/web-fetch-transport.ts`
- `src/tools/web-fetch.ts`
- `tests/web-fetch-transport.test.ts`
- `tests/web-fetch.test.ts`

## Non-Goals
- Do not weaken any SSRF, redirect, MIME, or size limits in `web-fetch-transport.ts`.
- Do not make real network calls in unit tests.

## Requirements
- In `src/tools/web-fetch-transport.ts`:
  - Add optional `signal?: AbortSignal` to `WebFetchTransportParams`.
  - Check `signal?.aborted` before DNS resolution, before every redirect hop, and before issuing each HTTP/HTTPS request (throwing a clean `AbortError`).
  - Register an `'abort'` listener while a hop request/response is active that immediately calls `req.destroy()` and `activeRes?.destroy()` and settles with `AbortError`, removing the listener cleanly in `cleanup()`.
- In `src/tools/web-fetch.ts`:
  - Forward `context.signal` to `transport.fetch({ url, ..., signal: context.signal })` and short-circuit immediately if `context.signal?.aborted` is true before calling transport.
- Add offline unit tests in `tests/web-fetch-transport.test.ts` and `tests/web-fetch.test.ts` covering pre-abort before DNS/request, abort during redirect hop, abort mid-stream (`req.destroy()` / `res.destroy()` called and abort listener removed), and `web_fetch` tool signal propagation.

## Acceptance Criteria
- [x] `web-fetch-transport` aborts cleanly across DNS, redirects, and active streams with listener cleanup
- [x] `web_fetch` forwards `ToolContext.signal` and short-circuits when pre-aborted
- [x] `npm run typecheck` passes
- [x] `npm test` passes
