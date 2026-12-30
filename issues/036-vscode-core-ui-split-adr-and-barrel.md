# Issue 036: Core/UI Split ADR & Public Core Barrel (`src/core-api.ts`)

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 031, 035

## Goal
Codify the Core/UI architectural boundary in `docs/adr/0001-vscode-core-ui-split.md`, expose Takt's terminal-free core surface via `src/core-api.ts`, and verify offline execution with zero CLI/readline imports.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-vscode-extension.md`
- `docs/adr/_TEMPLATE.md`
- `docs/architecture.md`
- `src/types.ts`
- `src/core/agent-loop.ts`
- `src/core/token-tracker.ts`
- `src/tools/index.ts`
- `src/tools/web-search.ts`
- `src/tools/web-fetch.ts`
- `src/tools/web-fetch-transport.ts`
- `src/llm/gemini-client.ts`
- `src/llm/gemini-web-search.ts`
- `src/context/discovery.ts`
- `src/context/prompt.ts`

## Target Files (Create / Modify)
- `docs/adr/0001-vscode-core-ui-split.md`
- `src/core-api.ts`
- `tests/core-api.test.ts`
- `docs/architecture.md`

## Non-Goals
- Do not refactor the repository into an npm workspaces monorepo (`packages/*`).
- Do not export `src/config.ts`, `src/cli.ts`, `src/ui/*`, or `node:readline` from `src/core-api.ts`.

## Requirements
- Create `docs/adr/0001-vscode-core-ui-split.md` using `docs/adr/_TEMPLATE.md`, recording the Option A decision (`src/core-api.ts` barrel + `extensions/vscode/` bundled via `esbuild` CJS `--target=node20 --external:vscode`, keeping root CLI packaging untouched).
- Create `src/core-api.ts` exporting ONLY terminal-free core primitives:
  - `AgentLoop`, `DEFAULT_SYSTEM_INSTRUCTION`, `COMPACTION_SYSTEM_INSTRUCTION`, `TokenTracker`, `ToolRegistry`, `truncateOutput`
  - `GeminiLlmClient`, `GeminiWebSearchClient`
  - `createDefaultTools`, `createLoadSkillTool`, `createWebSearchTool`, `createWebFetchTool`, `createNodeWebFetchTransport`, `resolveWorkspacePath`, `resolveContainedPath`, `isProtectedEnvFile`
  - `discoverAgentContext`, `resolveHomeDir`, `listPresets`, `resolvePreset`, `composeSystemInstruction`
  - All shared core types (`src/types.ts`, `AgentLoopOptions`, `AgentLoopCallbacks`, `AgentTurnResult`, `CompactResult`, `WebSearchClient`, `WebFetchTransport`, `DiscoveredSkill`, `DiscoveredContext`, `PresetInfo`).
- Create `tests/core-api.test.ts` verifying:
  - Constructing and executing a mocked `AgentLoop` solely via `src/core-api.ts` imports (zero API calls).
  - Static source/graph guard asserting `src/core-api.ts` does NOT import `src/config.ts`, `src/cli.ts`, `src/ui/*`, or `node:readline`.
- Update `docs/architecture.md` with a concise note linking `src/core-api.ts` and ADR 0001.

## Acceptance Criteria
- [ ] `docs/adr/0001-vscode-core-ui-split.md` documents the Core/UI boundary decision
- [ ] `src/core-api.ts` exports the complete terminal-free core surface with zero CLI/config/readline dependencies
- [ ] `tests/core-api.test.ts` passes offline
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
