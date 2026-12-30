# Issue 033: `web_fetch` Tool Contract, Post-Decode Fencing & Full-URL Confirm Card

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 032

## Goal
Implement `createWebFetchTool` (`capability: 'network'`, `requiresConfirmation: true`) with post-decode untrusted-data fencing and fence-preserving truncation, and add a full-URL wrapped `web_fetch` confirmation card in `src/ui/renderer.ts`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-fetch-tool.md`
- `src/types.ts`
- `src/tools/web-fetch-transport.ts`
- `src/tools/html-to-text.ts`
- `src/tools/web-search.ts`
- `src/ui/renderer.ts`
- `tests/ui.test.ts`

## Target Files (Create / Modify)
- `src/tools/web-fetch.ts`
- `src/ui/renderer.ts`
- `tests/web-fetch.test.ts`
- `tests/ui.test.ts`

## Non-Goals
- Do not re-export `web_fetch` through `src/tools/index.ts` (CLI imports directly when `--web-fetch` is set, matching `web-search.ts`).
- Do not modify `src/cli.ts`, `src/config.ts`, or `src/types.ts`.

## Requirements
- **`src/tools/web-fetch.ts`**:
  - Export `createWebFetchTool(transport: WebFetchTransport, options?: WebFetchToolOptions): Tool` (`name: 'web_fetch'`, `capability: 'network'`, `requiresConfirmation: true`).
  - Parameters: `url` (required `http:`/`https:` string validated via `validateFetchUrl`), `maxChars` (optional finite number clamped/validated within `[200, 4000]`, default `4000`).
  - Invoke `htmlToText()` **only** when normalized MIME is `text/html` or `application/xhtml+xml`; keep other allowlisted MIME types (`text/plain`, `text/markdown`, `application/json`, `application/xml`) unchanged before sanitization.
  - **Post-decode sanitization**: after `htmlToText()`, normalize `\r\n`/`\r`->`\n`, strip unsafe control chars (preserving `\t`/`\n`), neutralize `[BEGIN|END UNTRUSTED WEB PAGE CONTENT...]` markers (blocking entity-encoded fence breakouts like `&#91;END UNTRUSTED WEB PAGE CONTENT&#93;`) in BOTH body and `finalUrl`.
  - Truncate body to `maxChars` *inside* the fence (`\n... [content truncated]`) preserving `[END UNTRUSTED WEB PAGE CONTENT]`, propagating `truncated: true` if either `truncatedBytes` or char truncation occurred.
- **`src/ui/renderer.ts`**:
  - Add an explicit `toolName === 'web_fetch'` branch in `formatConfirmCard()` using `appendWrappedField(bodyLines, 'url:     ', args.url, caps)` so the **complete** sanitized URL is wrapped to `caps.columns` without 120-char truncation, plus `maxChars` if explicitly provided (falling back to generic compact args if `args.url` is non-string).
- Add thorough offline tests in `tests/web-fetch.test.ts` (including entity-encoded fence breakout defense, MIME routing, `truncatedBytes` propagation, `readonly` blocking via `ToolRegistry`) and `tests/ui.test.ts` (full `> 120`-char URL display & ANSI/CR sanitization).

## Acceptance Criteria
- [ ] `web_fetch` declares `capability: 'network'` and `requiresConfirmation: true`
- [ ] Post-decode fence neutralization blocks entity-encoded fence breakouts and preserves closing fence under truncation
- [ ] `formatConfirmCard('web_fetch', { url })` displays the complete sanitized URL wrapped to `columns` without 120-char truncation
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
