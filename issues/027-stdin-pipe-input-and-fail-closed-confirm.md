# Issue 027: Stream-Bounded Stdin Pipe Input, Hardened Framing & Non-TTY Fail-Closed Confirm

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 024

## Goal
Support piping data into one-shot `takt -p "..."` (e.g., `git diff | takt -p "要約して"`) with a `128 KiB` stream read cap, Windows PowerShell BOM stripping, `16000`-char truncation, nonce-delimited untrusted-data framing, and fail-closed non-TTY confirmation.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-modes-and-stdin-pipe.md`
- `src/cli.ts`
- `src/tools/registry.ts`
- `tests/cli.test.ts`
- `README.md`

## Target Files (Create / Modify)
- `src/cli.ts`
- `tests/cli.test.ts`
- `README.md`

## Non-Goals
- Do not support bare piped stdin without `-p` (`cat file | takt` fails fast with exit `1`).
- Do not add `--max-stdin-chars` or `--max-stdin-bytes` flags.

## Requirements
- Export `MAX_STDIN_READ_BYTES = 128 * 1024`, `DEFAULT_MAX_STDIN_CHARS = 16000`, `StdinReadResult { text: string; bytesTruncated: boolean }`, and pure helper `buildStdinPrompt(prompt: string, stdinText: string, boundary?: string): string`.
- Extend `CliIo` with `stdinIsTTY?: boolean;` and `readStdin?: (maxBytes: number) => Promise<StdinReadResult>;`.
- Resolve `stdinIsTTY = io?.stdinIsTTY ?? (io?.readStdin ? false : io?.promptLine ? true : Boolean(process.stdin.isTTY))`.
- Instantiate `createTerminalLineReader()` ONLY when `!io?.promptLine && stdinIsTTY`.
- Default `readProcessStdin(maxBytes = MAX_STDIN_READ_BYTES)`: reads `Buffer` chunks from `process.stdin`, stops immediately once `totalBytes >= maxBytes` (slicing to `<= maxBytes` and pausing/destroying stream so oversized pipes cannot OOM), strips a single leading UTF-8 BOM (`\uFEFF`), and returns `{ text, bytesTruncated }`.
- When `!stdinIsTTY`:
  - If `config.prompt === undefined || config.prompt.trim() === ''`: write `Error: Piped stdin requires -p/--prompt (e.g., git diff | takt -p "summarize").\n` to `stderr` and exit `1` without reading stdin or calling LLM.
  - Otherwise read stdin, strip a single leading `\uFEFF`, and if `text.trim() === ''` pass `config.prompt` verbatim.
  - If non-empty: apply `truncateOutput(text, DEFAULT_MAX_STDIN_CHARS)`; if `bytesTruncated || charsTruncated`, write privacy-safe truncation notice to `stderr` (never echoing raw stdin); compose prompt via `buildStdinPrompt` using per-invocation `stdin_data_<12-hex>` boundary (`crypto.randomBytes(6).toString('hex')`), escaping embedded `</stdin_data_...>` as `<\/stdin_data_...>` and framing as untrusted data.
- Fail-closed non-TTY confirmation: when `!stdinIsTTY && !io?.promptLine && !config.autoApprove && !io?.confirm`, deny allowed mutating tools (`false`) immediately without reading stdin, **suppress** `formatConfirmCard` on `stdout` so piped `-p` `stdout` stays clean, and write actionable denial to `stderr`.
- Add thorough tests in `tests/cli.test.ts` (piped `-p`, BOM stripping, empty/BOM-only stdin, byte & char truncation notice without leaking stdin text, delimiter tag escaping, piped without `-p` exit `1`, fail-closed non-TTY confirm keeping stdout clean) and document `--mode`, `/mode`, `/compact`, and piped `-p` usage in `README.md`.

## Acceptance Criteria
- [x] `git diff | takt -p "..."` flow works with `128 KiB` byte cap, BOM strip, `16000`-char cap, and nonce delimiter escaping
- [x] Piped stdin without `-p` exits `1` with actionable error; non-TTY confirm fails closed to `stderr` without printing confirm card to `stdout`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
