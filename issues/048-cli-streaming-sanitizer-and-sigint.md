# Issue 048: CLI Streaming Sanitizer, Spinner Coordination, `SIGINT` & `/compact` Abort Wiring

- **Status**: done
- **Model Recommendation**: inherit
- **Depends On**: 045, 046, 047

## Goal
Implement the TTY stream sanitizer, `Spinner` + streaming coordination, `readline` abortable prompt (`iface.question(prompt, { signal }, cb)`), and `SIGINT` / `/compact` abort handling in the CLI.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-streaming-and-abort.md`
- `src/core/agent-loop.ts`
- `src/ui/terminal.ts`
- `src/ui/spinner.ts`
- `src/ui/renderer.ts`
- `src/cli.ts`
- `tests/terminal.test.ts`
- `tests/cli.test.ts`

## Target Files (Create / Modify)
- `src/ui/terminal.ts`
- `src/cli.ts`
- `tests/terminal.test.ts`
- `tests/cli.test.ts`

## Non-Goals
- Do not add Markdown live re-rendering, double Ctrl+C force-exit, or VS Code extension streaming wiring.
- Do not use `Promise.race` around `readline.question` (must use Node's native `{ signal }` option so internal readline callbacks are cancelled cleanly).

## Requirements
- In `src/ui/terminal.ts`:
  - Export `createStreamSanitizer()` returning `{ push(chunk: string): string; flush(): string }`:
    - Strips 7-bit `\x1b` AND 8-bit C1 (`\x9b`, `\x9d`, `\x90`, `\x98`, `\x9e`, `\x9f`) CSI/OSC/DCS/SOS/PM/APC sequences cleanly even when split across chunks.
    - Caps incomplete escape buffer at 64 chars (discarding/sanitizing on overflow and on `flush()`).
    - Normalizes cross-chunk `\r\n?` to `\n` via `pendingCr` state (preventing `\r` line-overwrite spoofing).
  - Apply `createStreamSanitizer()` on TTY output; pass text through cleanly when non-TTY piped (`-p`).
- In `src/cli.ts`:
  - Reset `stepStreamedText = false` on every `onLlmStart`; stop `spinner` immediately on first `onTextDelta`.
  - Track whether the last emitted stream character was `\n`; call `streamSanitizer.flush()` at `onLlmEnd`, immediately before `onToolCall`, immediately before confirmation prompts, and on abort/exception. Before `onToolCall` or unsuppressed `result.answer`, emit a single `\n` ONLY if streamed output was emitted and did not already end with `\n`.
  - Suppress duplicate `result.answer` output ONLY when `result.stopReason === 'completed' && stepStreamedText`. Return exit code `130` when `-p` one-shot mode is aborted.
  - Update `LineReader.ask(prompt, signal?)`, `CliIo.promptLine`, and `createConfirmHandler` to accept `signal?: AbortSignal`, using Node's `iface.question(prompt, { signal }, cb)` (with pre-abort check and listener cleanup).
  - Wire `SIGINT` handling: when a turn or `/compact` is active in REPL, abort `activeController` and stay in REPL; when idle in REPL, exit cleanly with code `0`; always remove `SIGINT` listener in `finally`.
  - Connect abort signal into `SlashCommandDeps` and handle `case 'aborted'` in `/compact`.
- Add offline unit tests in `tests/terminal.test.ts` and `tests/cli.test.ts` covering chunk-split 7-bit/C1 escape sequences, 64-char buffer overflow & `flush()`, cross-chunk `\r\n` normalization, streaming + spinner stop + trailing newline before tool call, `iface.question` pre-abort & listener cleanup, REPL `SIGINT` during turn/confirm/`/compact` vs idle, and `-p` abort exit code `130`.

## Acceptance Criteria
- [x] `createStreamSanitizer()` safely strips split 7-bit/8-bit C1 sequences and normalizes `\r\n?` across chunks
- [x] `SIGINT` cleanly aborts active turns, confirms, and `/compact` without `readline` callback collisions, and returns exit `130` in `-p` mode
- [x] `npm run typecheck`, `npm test`, and `npm run build` pass
