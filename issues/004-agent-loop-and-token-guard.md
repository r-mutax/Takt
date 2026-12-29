# Issue 004: Core Agent Loop and Token Budget Guard

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 002, 003

## Goal
Implement `TokenTracker` and `AgentLoop` (ReAct tool-calling loop) with step limits, cumulative token budget enforcement, and user confirmation callbacks for mutating/shell tools.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `src/types.ts`
- `src/tools/registry.ts`
- `.agents/skills/takt-architecture/SKILL.md`
- `.agents/skills/takt-architecture/references/tool-contract.md`

## Target Files (Create / Modify)
- `src/core/token-tracker.ts`
- `src/core/agent-loop.ts`
- `tests/agent-loop.test.ts`

## Requirements
1. **`src/core/token-tracker.ts`**:
   - Export `TokenTracker` class:
     - Tracks `lastTurn: TokenUsage` and `cumulative: TokenUsage` and `budget: number`.
     - `record(usage: TokenUsage): void`
     - `isOverBudget(): boolean` (`cumulative.totalTokens >= budget`)
     - `reset(): void`
     - `formatSummary(): string` (e.g., `in=120, out=45, session=165 / 50000`)
2. **`src/core/agent-loop.ts`**:
   - Export `DEFAULT_SYSTEM_INSTRUCTION` (concise, < 250 tokens, instructing Takt to read only needed files, use tools carefully, and answer clearly in the user's language).
   - Export `AgentLoopCallbacks` optional hooks for UI observability:
     - `onToolCall?: (name: string, args: Record<string, unknown>) => void`
     - `onToolResult?: (name: string, result: ToolResult) => void`
   - Export `AgentTurnResult`:
     - `answer: string`
     - `steps: number`
     - `stopReason: 'completed' | 'max_steps' | 'token_budget'`
     - `turnUsage: TokenUsage`
     - `cumulativeUsage: TokenUsage`
   - Export `AgentLoop` class:
     - Accepts `{ llm, registry, tracker, workspaceRoot, maxSteps, confirm, systemInstruction?, callbacks? }`.
     - Maintains `history: ConversationMessage[]` across turns (`clearHistory()` method included).
     - `runTurn(userInput: string): Promise<AgentTurnResult>`:
       - Checks `tracker.isOverBudget()` before starting.
       - Appends user text message to history.
       - Loops up to `maxSteps`:
         1. Calls `llm.generate({ systemInstruction, contents: history, tools: registry.getDefinitions() })`.
         2. Records `usage` into `tracker` and accumulates `turnUsage`.
         3. Appends model response message (`text` and/or `function_call` parts) to history.
         4. If no `functionCalls`, returns `{ answer: response.text, steps, stopReason: 'completed', ... }`.
         5. If `tracker.isOverBudget()`, stops cleanly with `stopReason: 'token_budget'` and helpful message.
         6. For each requested function call:
            - Looks up tool in `registry`.
            - If tool has `requiresConfirmation`, calls `await confirm(call.name, call.args)`. If rejected, produces `{ ok: false, output: 'User denied execution of this tool.' }` without executing it.
            - Otherwise executes tool via `registry.execute(...)`.
            - Invokes `callbacks?.onToolCall` / `callbacks?.onToolResult`.
         7. Appends a single `role: 'user'` message containing all `function_response` parts to history.
       - If loop finishes `maxSteps` without a final answer, returns `stopReason: 'max_steps'` with a clear summary message.
3. **`tests/agent-loop.test.ts`**:
   - Mock `LlmClient` with queued responses (0 API calls).
   - Test: (1) direct answer in 1 step, (2) multi-step tool call -> tool result -> final answer, (3) confirmation approved vs denied (`write_file` not called when denied, denial passed back to LLM), (4) `maxSteps` stop brake, (5) `tokenBudget` stop brake, (6) `clearHistory()` resets conversation history.

## Acceptance Criteria
- [ ] `TokenTracker` and `AgentLoop` handle normal, multi-tool, denied-tool, max-steps, and token-budget scenarios cleanly
- [ ] All tests run offline with mocked `LlmClient`
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
