---
name: takt-architecture
description: >-
  Architecture reference for the Takt CLI coding agent. Load on demand when designing
  or modifying shared types, the agent loop, tool contracts, or the Gemini API adapter.
---

# Takt Architecture Reference

## Layering & Dependency Direction

`cli.ts` -> `core/agent-loop.ts` -> (`llm/gemini-client.ts`, `tools/registry.ts`, `core/token-tracker.ts`) -> `types.ts`

- Higher layers depend on interfaces in `src/types.ts`, never concrete SDK internals.
- `AgentLoop` receives `LlmClient`, `ToolRegistry`, `TokenTracker`, and `ConfirmHandler` via constructor/options (dependency injection) so 100% of loop behavior is unit-testable offline.

## Built-In Token Economy Rules

1. **Default Model**: `gemini-flash-latest` (configurable via `TAKT_MODEL` or `--model`).
2. **Tool Output Truncation**: `ToolRegistry` caps tool output at `maxOutputChars` (default `8000`) keeping head + tail with an explicit truncation notice.
3. **Loop Brakes**:
   - `maxSteps` (default `10`): maximum LLM round-trips per user turn.
   - `tokenBudget` (default `50000`): cumulative session token limit; stops cleanly when exceeded.
4. **System Prompt Discipline**: Keep Takt's own system prompt short (< 300 tokens), instructing the model to inspect only needed files and be concise.

## Detailed Contract

See [tool-contract.md](./references/tool-contract.md) for exact JSON schema and message shapes.
