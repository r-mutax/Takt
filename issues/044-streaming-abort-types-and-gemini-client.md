# Issue 044: Core Streaming & `AbortSignal` Contracts and `GeminiLlmClient` Streaming

- **Status**: done
- **Model Recommendation**: inherit
- **Depends On**: none

## Goal
Extend shared core types with optional `signal` and `onTextDelta` fields (100% backward-compatible) and implement streaming + abort support in `GeminiLlmClient` with full API-key error redaction.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-streaming-and-abort.md`
- `src/types.ts`
- `src/llm/gemini-client.ts`
- `tests/gemini-client.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/llm/gemini-client.ts`
- `tests/gemini-client.test.ts`

## Non-Goals
- Do not add a second method to `LlmClient` (keep single `generate(params)` method for backward compatibility with existing mocks).
- Do not expose `part.thought` chunks to `onTextDelta`.
- Do not modify `AgentLoop`, tools, or `cli.ts` in this issue.

## Requirements
- In `src/types.ts`:
  - Add optional `signal?: AbortSignal` and `onTextDelta?: (chunk: string) => void` to `LlmGenerateParams`.
  - Add optional `signal?: AbortSignal` to `ToolContext`.
  - Add optional 3rd parameter `signal?: AbortSignal` to `ConfirmHandler`.
- In `src/llm/gemini-client.ts`:
  - Add optional `generateContentStream?(params): Promise<AsyncIterable<GeminiGenerateContentResult>>` to `GeminiModelsClient` and propagate `params.signal` to `config.abortSignal` for both `generateContent` and `generateContentStream`.
  - When `params.onTextDelta` is provided AND `models.generateContentStream` is available, iterate chunks:
    - Check `params.signal?.aborted` before and during iteration; on abort, attempt `await iterator.return?.()` cleanly and throw an `AbortError`.
    - Emit ONLY non-`thought` text deltas via `params.onTextDelta(delta)` (never empty deltas or `part.thought`).
    - Accumulate `text` and `functionCalls` across chunks and update `usageMetadata` from the latest chunk that provides it.
  - When `onTextDelta` is omitted or `generateContentStream` is unavailable, fall back cleanly to `generateContent`.
  - Wrap `generateContentStream` invocation, `for await` iteration, and `return?.()` inside a single `try/catch` applying `toSanitizedError(error, this.apiKey)` while preserving `AbortError` (`name === 'AbortError'`, including `DOMException`) and redacting API keys from `error.message` and `error.cause`.
- Add offline unit tests in `tests/gemini-client.test.ts` covering streaming deltas, `thought` exclusion, mixed text + `functionCalls` chunks, final `usageMetadata` accumulation, fallback when `generateContentStream` is absent, pre-abort / mid-stream abort (`return()` called & `AbortError` thrown), and API key redaction in stream errors.

## Acceptance Criteria
- [x] Existing `LlmClient` mocks remain 100% compatible without changes
- [x] Streaming emits non-thought deltas, accumulates calls/usage, handles abort cleanly, and redacts API keys on stream errors
- [x] `npm run typecheck` passes
- [x] `npm test` passes
