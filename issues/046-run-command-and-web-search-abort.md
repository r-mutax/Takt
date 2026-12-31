# Issue 046: `AbortSignal` Propagation in `run_command` and `web_search`

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 042, 044

## Goal
Propagate `ToolContext.signal` into `run_command` (with safe Windows process-tree termination via `execFile('taskkill', ...)` + fallback) and `web_search` / `GeminiWebSearchClient`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-streaming-and-abort.md`
- `src/types.ts`
- `src/tools/run-command.ts`
- `src/tools/web-search.ts`
- `src/llm/gemini-web-search.ts`
- `tests/tools.test.ts`
- `tests/web-search.test.ts`

## Target Files (Create / Modify)
- `src/tools/run-command.ts`
- `src/tools/web-search.ts`
- `src/llm/gemini-web-search.ts`
- `tests/tools.test.ts`
- `tests/web-search.test.ts`

## Non-Goals
- Do not invoke a shell for `taskkill` or add third-party process-tree packages.
- Do not modify `web-fetch` files (handled in Issue 047).

## Requirements
- In `src/tools/run-command.ts`:
  - If `context.signal?.aborted` is true before spawning, return immediately without spawning a child process.
  - Register an `'abort'` listener on `context.signal` (removed cleanly in `finish()` via `removeEventListener`).
  - On abort:
    - On Windows (`process.platform === 'win32'`), strictly validate `typeof child.pid === 'number' && Number.isInteger(child.pid) && child.pid > 0` and terminate the process tree using `execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })` (NEVER via shell), falling back to `child.kill()` on error and guaranteeing resolution within 500ms via an `unref()`'d fallback timer.
    - On non-Windows, call `child.kill('SIGTERM')` with fallback resolution.
  - Support clean DI for process termination helper so tests verify PID validation and `execFile('taskkill', ...)` arguments offline without killing host processes.
- In `src/llm/gemini-web-search.ts` and `src/tools/web-search.ts`:
  - Add optional `signal?: AbortSignal` to `WebSearchParams` and pass it to `config.abortSignal` in `GeminiWebSearchClient` (preserving `AbortError` through `toSanitizedError` while redacting API keys).
  - Forward `context.signal` from `web_search` tool to `webSearchClient.search(...)` and short-circuit on pre-aborted signal.
- Add offline unit tests in `tests/tools.test.ts` and `tests/web-search.test.ts` covering pre-abort, mid-execution abort & listener cleanup, Windows `taskkill` PID guard + fallback, and `web_search` signal propagation / API-key redaction.

## Acceptance Criteria
- [x] `run_command` stops cleanly on `AbortSignal`, validates PID strictly before `execFile('taskkill', ...)`, and removes abort listeners on completion
- [x] `web_search` and `GeminiWebSearchClient` propagate `signal` to `config.abortSignal` with zero real API calls in tests
- [x] `npm run typecheck` passes
- [x] `npm test` passes
