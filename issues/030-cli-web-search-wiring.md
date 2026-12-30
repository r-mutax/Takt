# Issue 030: Opt-In `--web-search` CLI/Config Wiring & Docs

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 025, 026, 028, 029

## Goal
Wire opt-in `--web-search` support into `TaktConfig`, `loadConfig`, and `runCli` (registering `web_search` only when enabled), add offline DI test hooks, and update `README.md` with all new CLI options and REPL commands.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-search-tool.md`
- `src/types.ts`
- `src/config.ts`
- `src/llm/gemini-web-search.ts`
- `src/tools/web-search.ts`
- `src/cli.ts`
- `tests/config.test.ts`
- `tests/cli.test.ts`
- `README.md`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/config.ts`
- `src/cli.ts`
- `tests/config.test.ts`
- `tests/cli.test.ts`
- `README.md`

## Non-Goals
- Do not enable `--web-search` by default or allow `web_search` in `--mode readonly`.
- Do not make real network calls in any unit test.

## Requirements
- **`src/types.ts` & `src/config.ts`**:
  - Add `webSearch: boolean` to `TaktConfig` (default `false`) and parse `--web-search` in `loadConfig`.
- **`src/cli.ts`**:
  - Add optional `createWebSearchClient?: (config: TaktConfig) => WebSearchClient` to `CliIo`.
  - When `config.webSearch === true`, instantiate `webSearchClient` (via `io?.createWebSearchClient` or `new GeminiWebSearchClient({ apiKey: config.apiKey, model: config.model })`) and append `createWebSearchTool(webSearchClient)` to the tools passed into `ToolRegistry`. When `false`, do not register `web_search` (zero schema tokens / zero egress).
  - Update `formatHelpText()` to document `--web-search` and warn that combining `--web-search` with `-y/--yes` auto-approves outbound Google Search queries without manual review.
- **`tests/config.test.ts` & `tests/cli.test.ts`**:
  - Test `--web-search` default `false` and flag parsing; test conditional registration (absent by default, registered when `--web-search`), full-query confirmation flow, `--mode readonly --web-search` blocking `web_search`, and non-TTY piped fail-closed confirmation.
- **`README.md`**:
  - Ensure all newly shipped options (`--mode`, `--preset`, `--no-context`, `--web-search`), tools (`edit_file`, `grep`, `load_skill`, `web_search`), and REPL commands (`/compact`, `/mode`, `/skills`) are concisely documented.

## Acceptance Criteria
- [x] `--web-search` defaults to `false`; `web_search` is registered only when explicitly enabled
- [x] `--mode readonly --web-search` blocks `web_search` via `'network'` capability enforcement
- [x] `--help` and `README.md` document `--web-search` (with `-y` warning) and all new flags/tools/commands
- [x] `npm run typecheck` passes
- [x] `npm test` passes
- [x] `npm run build` passes
