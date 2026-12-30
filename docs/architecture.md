# Takt Architecture

This document is the canonical design reference for the Takt MVP (`v0.1.0`).

## 1. Design Principles

- **Minimal Codebase**: Small, focused modules under `src/` with strict TypeScript (`"strict": true`, ESM `.js` relative imports, zero `any`).
- **Dependency Injection & Testability**: Core orchestration (`AgentLoop`) and CLI (`runCli`) accept interfaces (`LlmClient`, `ConfirmHandler`, `CliIo`, `GeminiModelsClient`) instead of hardcoding SDK or terminal I/O.
- **Zero-Cost Offline Testing**: Unit tests mock `LlmClient` or `GeminiModelsClient` and never perform network calls or consume API quota.
- **Built-In Token Economy**: Token efficiency is enforced in code via model defaults, output truncation, step/budget limits, and a short system prompt.
- **Workspace-Bounded Security**: Filesystem access, `.env` protection, confirmation gating, and secret stripping/redaction are enforced in the tool and LLM layers rather than relying on prompt compliance alone.

## 2. Module Layering & Dependency Flow

```mermaid
flowchart TD
  CLI["src/cli.ts (REPL / One-shot CLI)"] --> CFG["src/config.ts"]
  CLI --> LOOP["src/core/agent-loop.ts (AgentLoop)"]
  CLI --> GEMINI["src/llm/gemini-client.ts (GeminiLlmClient)"]
  CLI --> REG["src/tools/registry.ts (ToolRegistry)"]
  CLI --> TOOLS["src/tools/*.ts (Tools)"]
  CLI --> TRACKER["src/core/token-tracker.ts (TokenTracker)"]

  LOOP --> TRACKER
  LOOP --> REG
  LOOP --> TYPES["src/types.ts (Shared Contracts)"]

  GEMINI --> TYPES
  REG --> TYPES
  TOOLS --> WPATH["src/tools/workspace-path.ts"]
  TOOLS --> TYPES
  CFG --> TYPES
  TRACKER --> TYPES
```

| Module | Responsibility |
| :--- | :--- |
| `src/core-api.ts` | Terminal-free public Core barrel for non-CLI hosts (exports `AgentLoop`, tools, LLM/search clients, context/preset helpers, and shared contracts; see [ADR 0001](./adr/0001-vscode-core-ui-split.md)). |
| `src/types.ts` | Provider-agnostic contracts (`LlmClient`, `ConversationMessage`, `Tool`, `ToolResult`, `ConfirmHandler`, `TaktConfig`, `TokenUsage`). |
| `src/config.ts` | Resolves `TaktConfig` with precedence: CLI flags > `process.env` > `.env` > defaults (`gemini-2.5-flash`, `maxSteps=10`, `tokenBudget=50000`, `maxOutputChars=8000`). |
| `src/cli.ts` | Parses CLI options, handles one-shot (`-p`) and interactive REPL (`/help`, `/usage`, `/clear`, `/exit`, `/quit`), wires DI dependencies, and renders tool/confirmation prompts. |
| `src/core/agent-loop.ts` | Runs the ReAct tool-calling loop with step/budget guards, confirmation checks, history rollback on errors, and UI observability callbacks. |
| `src/core/token-tracker.ts` | Accumulates `promptTokens`, `candidatesTokens`, and `totalTokens` per turn and per session, and checks budget exhaustion (`cumulative.totalTokens >= budget`). |
| `src/llm/gemini-client.ts` | Adapts `ConversationMessage[]` and `ToolDefinition[]` to `@google/genai`, filters thought parts (`!part.thought`), and redacts API keys from thrown errors. |
| `src/tools/registry.ts` | Registers `Tool` instances, exposes `ToolDefinition[]`, catches tool errors safely, and truncates oversized outputs. |
| `src/tools/workspace-path.ts` | Enforces workspace root containment (lexical + symlink/`realpath` traversal) and `.env` file protection. |
| `src/tools/*.ts` | Built-in workspace tools: `list_files`, `read_file`, `write_file`, and `run_command`. |

## 3. Agent Loop & Token Economy

### ReAct Step Flow & History Integrity
1. **Pre-turn budget check**: Before calling the LLM, `AgentLoop.runTurn` checks `tracker.isOverBudget()`. If already at or over budget, it returns immediately with `stopReason: 'token_budget'` (`steps: 0`).
2. **Turn execution (`1..maxSteps`)**:
   - Appends the user message to `_history` (recording `historyStart` beforehand).
   - Calls `llm.generate` with `systemInstruction`, a shallow copy of `_history`, and tool definitions.
   - Records `response.usage` in `TokenTracker`.
   - **Final text response** (`functionCalls.length === 0`): Appends the `model` turn and returns `stopReason: 'completed'`.
   - **Pre-tool budget check**: If `tracker.isOverBudget()` after the LLM response when `functionCalls` are present, `AgentLoop` appends a `model` text stop message instead of emitting an unanswered `functionCall` and returns `stopReason: 'token_budget'`.
   - **Tool execution**: Appends the `model` turn (`text` + `functionCall` parts), executes each tool sequentially via `ToolRegistry` (after `ConfirmHandler` approval when `requiresConfirmation` is `true`), and appends a single `user` turn containing all `function_response` parts.
3. **Max-step termination**: If `maxSteps` is reached without a final text response, appends a `model` stop message and returns `stopReason: 'max_steps'`.
4. **Error rollback**: Any thrown error inside `runTurn` resets `this._history.length = historyStart`, preventing partial or malformed turns from corrupting subsequent Gemini API history.

### Token-Saving Mechanisms
- **Default Model**: `gemini-2.5-flash` (overridable via `TAKT_MODEL` or `-m/--model`).
- **Tool Output Truncation**: `ToolRegistry` calls `truncateOutput(output, maxOutputChars)` (default `8000`). When exceeded, it preserves the first **60%** and last **25%** of `maxOutputChars` and inserts `\n... [truncated N chars to save tokens] ...\n`.
- **Loop Brakes**: `maxSteps` (default `10`) caps LLM round-trips per turn; `tokenBudget` (default `50000`) caps cumulative session tokens.
- **Concise System Prompt**: `DEFAULT_SYSTEM_INSTRUCTION` stays under 250 tokens and instructs the model to read only required files, inspect relevant sections, avoid redundant tool calls, and keep replies concise.

## 4. Security Boundaries

- **Workspace Root Containment (`resolveWorkspacePath`)**:
  - Rejects non-string paths and NUL bytes (`\0`).
  - Resolves `workspaceRoot` and `targetPath` lexically and verifies containment (case-insensitive on `win32`).
  - When `workspaceRoot` exists on disk, resolves `fs.realpathSync(workspaceRoot)` and walks up `targetPath` to its deepest existing ancestor via `fs.realpathSync` before re-appending non-existent segments. This blocks symlink escapes for both existing files and newly created targets.
- **Protected `.env` Blocking (`isProtectedEnvFile`)**:
  - `read_file` and `write_file` block reading or writing `.env` and `.env.*` files (checked on both the lexical path and its symlink-resolved target), allowing only `.env.example` and `.env.sample`.
- **Confirmation Gating (`requiresConfirmation`)**:
  - `list_files` and `read_file` have `requiresConfirmation: false`.
  - `write_file` and `run_command` have `requiresConfirmation: true`, invoking `ConfirmHandler` before execution unless `--yes` / `-y` is passed. Declining returns `{ ok: false, output: 'User denied execution of this tool.' }` to the model without throwing.
- **API Key Stripping & Redaction**:
  - `run_command` spawns shells (`powershell.exe -NoProfile -Command` on Windows; `sh -c` on POSIX, timeout default `30000ms`, max `120000ms`) with a sanitized environment that strips `GEMINI_API_KEY` and `GOOGLE_API_KEY`.
  - `GeminiLlmClient` redacts occurrences of the configured `apiKey` (replacing them with `[REDACTED]`) in thrown error messages and drops stack traces that contain the key.

## 5. Extensibility Notes

- **Alternative Frontends (e.g., VS Code Extension)**:
  - The terminal-free core boundary is codified in [ADR 0001](./adr/0001-vscode-core-ui-split.md) and exposed via `src/core-api.ts` (explicitly excluding `src/config.ts`, `src/cli.ts`, `src/ui/*`, and `node:readline`).
  - `AgentLoop` depends only on `types.ts`, `ToolRegistry`, and `TokenTracker`—zero terminal or `process.stdin`/`process.stdout` assumptions.
  - A VS Code adapter imports `src/core-api.ts` directly (bundled as CJS via `esbuild` in `extensions/vscode/`) and supplies:
    - `ConfirmHandler`: VS Code inline webview / quick-pick approval instead of readline `[y/N]`.
    - `AgentLoopCallbacks` (`onToolCall`, `onToolResult`): status bar, tree view, or webview progress events.
    - `LlmClient`: either `GeminiLlmClient` (backed by VS Code SecretStorage) or a custom provider implementation.
- **Adding New Tools**:
  - Implement the `Tool` interface (`definition`, `requiresConfirmation`, `execute`) and register it in `createDefaultTools()` (or pass a custom array to `ToolRegistry`).
  - All filesystem tools should route paths through `resolveWorkspacePath` and `isProtectedEnvFile`.
