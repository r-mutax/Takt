# Issue 032: SSRF-Safe HTTP/HTTPS Transport & Deterministic HTML-to-Text Extractor

- **Status**: done
- **Model Recommendation**: inherit
- **Depends On**: none

## Goal
Implement a zero-dependency SSRF-hardened `node:http`/`node:https` transport (DNS-pinned with `net.BlockList`, manual redirects, cumulative timeout, `512 KiB` truncate-and-parse) and a deterministic single-pass HTML-to-text extractor with 100% offline unit tests.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-web-fetch-tool.md`
- `src/tools/web-search.ts`

## Target Files (Create / Modify)
- `src/tools/web-fetch-transport.ts`
- `src/tools/html-to-text.ts`
- `tests/web-fetch-transport.test.ts`
- `tests/html-to-text.test.ts`

## Non-Goals
- Do not add third-party HTTP/HTML packages (`undici`, `cheerio`, `jsdom`) or gzip/br decompression in v1.
- Do not allow non-standard ports (`!= 80/443`), cookies, auth headers, or `POST` requests.
- Do not touch `src/cli.ts`, `src/config.ts`, or `src/ui/renderer.ts`.

## Requirements
- **`src/tools/web-fetch-transport.ts`**:
  - Export `DnsAddress`, `DnsLookup`, `WebFetchTransportParams`, `WebFetchTransportResult`, `WebFetchTransport`, `MAX_FETCH_BYTES = 512 * 1024`, `DEFAULT_TIMEOUT_MS = 10_000`, `MAX_REDIRECTS = 5`, `isBlockedIpAddress(ip)`, `validateFetchUrl(rawUrl)`, and `createNodeWebFetchTransport({ lookup?, now?, request? })`.
  - URL & port checks: `http:`/`https:` only, `<= 2048` chars, no control chars (use non-global regex for `.test()`!), no credentials (`username`/`password`), no IPv6 zone IDs (`%`/`%25`), canonicalized via `new URL()`; standard ports only (`80` for `http:`, `443` for `https:`); strip trailing dots & pre-reject `localhost` and `*.localhost`; validate IP literals directly before DNS.
  - Fail-closed `net.BlockList`: reject `net.isIP() === 0` & zone IDs; block IPv4 (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`, `255.255.255.255`) and IPv6 (`::/96`, `::ffff:0:0/96`, `::ffff:0:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001:0000::/32`, `2001:2::/48`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`).
  - Node 24 DNS pinning: resolve with `{ all: true }`, reject if empty or if **any** IP is blocked; pass `autoSelectFamily: false` + pinned `lookup` callback to `http.request`/`https.request` preserving `Host` and TLS `servername` SNI.
  - Single cumulative deadline (`now() + timeoutMs`) across DNS + all redirect hops + body streaming; manual redirects (`301/302/303/307/308`, max `5`), **blocking `https:` -> `http:` downgrades** and re-validating every hop.
  - Minimal headers (`User-Agent: takt-web-fetch`, `Accept`, `Accept-Encoding: identity`), reject non-2xx (`HTTP <status>`), reject non-`identity` `Content-Encoding`, allow MIME (before `;`) `text/*`, `application/json`, `application/xml`, `application/xhtml+xml`.
  - **Truncate-and-parse streaming cap (`512 KiB`)**: accumulate chunks up to `maxBytes`; on overflow slice at `maxBytes`, mark `truncatedBytes: true`, destroy stream cleanly without error, and decode via `new TextDecoder('utf-8').decode(buf)`.
- **`src/tools/html-to-text.ts`**:
  - Export `htmlToText(html: string): string`: strip HTML comments and `<script>`/`<style>`/`<noscript>`/`<svg>` blocks (including **unclosed** blocks/comments and trailing unclosed `<tag...` at EOF), insert block newlines, strip tags, decode named & decimal/hex numeric entities in a **single-pass** lookup-map regex (bounds-checking `String.fromCodePoint()` against NUL `0x00`, surrogates `0xD800–0xDFFF`, and `> 0x10FFFF`), and normalize whitespace.
- Add comprehensive 100% offline tests in `tests/web-fetch-transport.test.ts` and `tests/html-to-text.test.ts` (zero real network calls).

## Acceptance Criteria
- [x] `net.BlockList` blocks all specified IPv4/IPv6/mapped/NAT64/6to4/Teredo/zone-ID/`localhost`/non-80-443 vectors
- [x] DNS pinning uses `{ all: true }` + `autoSelectFamily: false`; cumulative timeout & `https->http` downgrade blocking verified offline
- [x] `512 KiB` truncate-and-parse handles multibyte UTF-8 boundaries cleanly; `htmlToText` handles unclosed tags & single-pass entity decoding without double-unescaping
- [x] `npm run typecheck` passes
- [x] `npm test` passes
