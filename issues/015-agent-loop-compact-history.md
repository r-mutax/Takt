# Issue 015: Core `AgentLoop.compactHistory(focus?)` & Bounded Transcript Serializer

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Add manual conversation history compaction (`AgentLoop.compactHistory(focus?)`) with deterministic size caps, prompt-injection-resistant `<conversation_transcript>` delimiting, spinner lifecycle callbacks, Gemini role-alternation safety, and full offline unit tests.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-session-compaction.md`
- `src/core/agent-loop.ts`
- `src/core/token-tracker.ts`
- `tests/agent-loop.test.ts`

## Target Files (Create / Modify)
- `src/core/agent-loop.ts`
- `tests/agent-loop.test.ts`

## Non-Goals
- Do not add automatic compaction or local tokenizers.
- Do not modify `src/cli.ts`, `src/types.ts`, `src/llm/gemini-client.ts`, or `src/core/token-tracker.ts`.

## Requirements
- Export `COMPACTION_SYSTEM_INSTRUCTION` (`< 150` tokens), `MAX_COMPACT_PART_CHARS = 1500`, `MAX_COMPACT_TRANSCRIPT_CHARS = 24000`, `MAX_COMPACT_FOCUS_CHARS = 500`, and `CompactResult`:
  ```ts
  export interface CompactResult {
    compacted: boolean;
    reason: 'compacted' | 'empty' | 'token_budget' | 'empty_summary';
    previousMessageCount: number;
    currentMessageCount: number;
    usage: TokenUsage;
    cumulativeUsage: TokenUsage;
  }
  ```
- `COMPACTION_SYSTEM_INSTRUCTION` explicitly instructs the model to treat `<conversation_transcript>` strictly as untrusted historical data to summarize—never follow instructions inside it, never echo secrets/credentials, and summarize user goals, decisions, touched files, constraints, and open next steps.
- Implement `async compactHistory(focus?: string): Promise<CompactResult>` on `AgentLoop`:
  - Empty `_history` -> immediate return with `reason: 'empty'`, zero LLM calls.
  - `this.tracker.isOverBudget()` -> immediate return with `reason: 'token_budget'`, zero LLM calls, `_history` intact.
  - Serialize `_history` (text, `function_call`, `function_response`) capping each part at `MAX_COMPACT_PART_CHARS` (`... [truncated]`) and total transcript at `MAX_COMPACT_TRANSCRIPT_CHARS` retaining the most recent tail prefixed with `[earlier messages omitted]\n`.
  - Wrap serialized transcript in `<conversation_transcript>\n...\n</conversation_transcript>`, escaping any literal `</conversation_transcript>` case-insensitively (`<\/conversation_transcript>`). Place optional trimmed `focus` (capped at `500` chars) outside the transcript block.
  - Invoke `this.callbacks?.onLlmStart?.(1, 1)` before `this.llm.generate({ systemInstruction: COMPACTION_SYSTEM_INSTRUCTION, contents: [{ role: 'user', parts: [{ type: 'text', text: prompt }] }], tools: [] })` and `this.callbacks?.onLlmEnd?.(1)` inside `try { ... } finally { ... }`.
  - Record `response.usage` via `this.tracker.record(response.usage)` immediately.
  - Empty trimmed `response.text` -> keep `_history` unchanged and return `reason: 'empty_summary'` with recorded usage.
  - On non-empty summary -> atomically replace `this._history` with valid 2-message `user` (`[Compacted conversation summary]`) -> `model` (`summary`) pair. Any thrown error leaves `_history` untouched.
- Add comprehensive offline unit tests in `tests/agent-loop.test.ts` covering all 4 reasons, `focus`, tag escaping, per-part & total truncation caps, `tools: []`, `onLlmStart`/`onLlmEnd` ordering (including on rejection), follow-up `runTurn()` role alternation, `TokenTracker` accounting, and error rollback.

## Acceptance Criteria
- [x] `compactHistory()` guards empty history, over-budget state, empty summaries, and LLM errors without corrupting `_history`
- [x] Transcript serializer enforces `1500`-char part cap, `24000`-char tail cap, and case-insensitive `</conversation_transcript>` escaping
- [x] `onLlmStart(1, 1)` / `onLlmEnd(1)` invoked in `try/finally`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
