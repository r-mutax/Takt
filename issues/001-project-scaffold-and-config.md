# Issue 001: Project Scaffold, Shared Types, and Config Loader

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Initialize the Node.js/TypeScript/Vitest toolchain for `takt`, define the shared provider-agnostic interfaces in `src/types.ts`, and implement environment/CLI config parsing in `src/config.ts`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `.env.example`
- `.agents/skills/takt-architecture/SKILL.md`
- `.agents/skills/takt-architecture/references/tool-contract.md`

## Target Files (Create / Modify)
- `package.json`
- `tsconfig.json`
- `vitest.config.ts`
- `src/types.ts`
- `src/config.ts`
- `tests/config.test.ts`

## Requirements
1. **`package.json`**:
   - `"name": "takt"`, `"version": "0.1.0"`, `"type": "module"`.
   - `"bin": { "takt": "./dist/cli.js" }`.
   - Scripts:
     - `"typecheck": "tsc --noEmit"`
     - `"build": "tsc"`
     - `"test": "vitest run"`
     - `"dev": "tsx src/cli.ts"`
   - Install runtime dependency `@google/genai` and devDependencies `typescript`, `@types/node`, `vitest`, `tsx`.
2. **`tsconfig.json`**:
   - Strict TypeScript (`"strict": true`), `"target": "ES2023"`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`, `"outDir": "dist"`, `"rootDir": "src"`, `"skipLibCheck": true`, `"sourceMap": true`.
   - `"include": ["src/**/*.ts"]`.
3. **`vitest.config.ts`**:
   - Node environment, include `tests/**/*.test.ts`.
4. **`src/types.ts`**:
   - Define and export:
     - `TokenUsage` (`promptTokens`, `candidatesTokens`, `totalTokens`)
     - `ToolParameterProperty` & `ToolParameterSchema` (JSON Schema subset for tool declarations)
     - `ToolDefinition` (`name`, `description`, `parameters`)
     - `FunctionCallPart` (`type: 'function_call'`, `name`, `args: Record<string, unknown>`)
     - `FunctionResponsePart` (`type: 'function_response'`, `name`, `response: Record<string, unknown>`)
     - `TextPart` (`type: 'text'`, `text: string`)
     - `MessagePart` union & `ConversationMessage` (`role: 'user' | 'model'`, `parts: MessagePart[]`)
     - `LlmGenerateParams` (`systemInstruction`, `contents`, `tools`) & `LlmResponse` (`text`, `functionCalls`, `usage`)
     - `LlmClient` interface (`generate(params: LlmGenerateParams): Promise<LlmResponse>`)
     - `ToolContext` (`workspaceRoot: string`)
     - `ToolResult` (`ok: boolean`, `output: string`, `truncated?: boolean`)
     - `Tool` interface (`definition`, `requiresConfirmation`, `execute(args, ctx)`)
     - `ConfirmHandler` (`(toolName: string, args: Record<string, unknown>) => Promise<boolean>`)
     - `TaktConfig` (`apiKey`, `model`, `maxSteps`, `tokenBudget`, `maxOutputChars`, `workspaceRoot`, `autoApprove`, `prompt?`, `showHelp`)
5. **`src/config.ts`**:
   - Implement `parseDotEnv(content: string): Record<string, string>` (pure function: handles `KEY=VALUE`, ignores `#` comments/blank lines, strips optional surrounding quotes).
   - Implement `loadConfig(argv: string[], env?: NodeJS.ProcessEnv, cwd?: string): TaktConfig`:
     - Loads `.env` from `cwd` if present (does NOT overwrite already-set process env vars).
     - Defaults: `model = 'gemini-flash-latest'`, `maxSteps = 10`, `tokenBudget = 50000`, `maxOutputChars = 8000`, `autoApprove = false`, `showHelp = false`.
     - Supports CLI flags: `-h/--help`, `-m/--model <id>`, `-p/--prompt <text>`, `--max-steps <n>`, `--token-budget <n>`, `--max-output-chars <n>`, `-y/--yes`.
     - Validates positive integer flags (throws clear Error on invalid values).
     - Does NOT throw if `apiKey` is empty during `loadConfig` when `showHelp` is true; provide a helper `assertApiKey(config: TaktConfig): void` for runtime validation.
6. **`tests/config.test.ts`**:
   - Test `parseDotEnv`, default values, env overrides (`GEMINI_API_KEY`, `TAKT_MODEL`), CLI flag overrides, precedence (CLI > env > `.env` > default), and invalid numeric flags.

## Acceptance Criteria
- [x] `npm install` succeeds cleanly in `C:\src\takt`
- [x] `src/types.ts` exports all required interfaces cleanly without `any`
- [x] `src/config.ts` loads defaults, `.env`, env vars, and CLI args with proper precedence
- [x] `npm run typecheck` passes
- [x] `npm test` passes
