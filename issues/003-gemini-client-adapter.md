# Issue 003: Gemini API Client Adapter (`@google/genai`)

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 001

## Goal
Implement `GeminiLlmClient` in `src/llm/gemini-client.ts` wrapping the official `@google/genai` SDK behind the provider-agnostic `LlmClient` interface, with full offline unit tests using an injected mock SDK transport.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `src/types.ts`
- `.agents/skills/takt-architecture/references/tool-contract.md`

## Target Files (Create / Modify)
- `src/llm/gemini-client.ts`
- `tests/gemini-client.test.ts`

## Requirements
1. **SDK Mapping (`src/llm/gemini-client.ts`)**:
   - Export `toGeminiContents(messages: ConversationMessage[])` (pure mapper converting internal `text`, `function_call`, `function_response` parts to Gemini SDK `Content[]` format).
   - Export `toGeminiTools(tools: ToolDefinition[])` (pure mapper converting `ToolDefinition[]` to `[{ functionDeclarations: [...] }]`; returns `undefined` if `tools` is empty).
   - Export `GeminiLlmClient implements LlmClient`:
     - Constructor accepts `{ apiKey: string; model: string; client?: GeminiModelsClient }` where `client` is optional dependency injection (defaults to `new GoogleGenAI({ apiKey }).models`) so unit tests can mock `generateContent` without any network call.
     - Calls `models.generateContent({ model, contents, config: { systemInstruction, tools } })`.
     - Extracts:
       - `text`: response text (empty string `""` if none or only function calls)
       - `functionCalls`: mapped to `Array<{ name: string; args: Record<string, unknown> }>`
       - `usage`: `{ promptTokens, candidatesTokens, totalTokens }` safely defaulted to `0` if `usageMetadata` is omitted.
     - Never includes `apiKey` in thrown error messages.
2. **SDK Type Alignment**:
   - Inspect `node_modules/@google/genai` type definitions only if needed to ensure strict TypeScript compatibility with `@google/genai` v3.x (`Type` enum or schema mapping).
3. **Unit Tests (`tests/gemini-client.test.ts`)**:
   - Zero real network calls!
   - Test `toGeminiContents` for user text, model text + function_call, user function_response.
   - Test `toGeminiTools` for non-empty and empty tool lists.
   - Test `GeminiLlmClient.generate` with mocked `generateContent` returning (a) plain text + usageMetadata, (b) functionCalls + missing usageMetadata, and (c) verifying `systemInstruction` and `model` are forwarded correctly.

## Acceptance Criteria
- [ ] `GeminiLlmClient` cleanly implements `LlmClient` using `@google/genai`
- [ ] Unit tests run completely offline with 0 API calls
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
