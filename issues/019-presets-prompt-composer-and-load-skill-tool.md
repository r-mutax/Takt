# Issue 019: Prompt Presets, Bounded Prompt Composer & `load_skill` Tool

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 013, 014

## Goal
Implement built-in + global user prompt presets, a strictly-capped (`<= 6,000` chars) trust-delimited system instruction composer (`src/context/prompt.ts`), and the single-arg read-only `load_skill(name)` tool (`capability: 'read'`).

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-presets-and-shared-skills.md`
- `src/types.ts`
- `src/core/agent-loop.ts`
- `src/tools/workspace-path.ts`
- `src/tools/index.ts`
- `src/context/discovery.ts`

## Target Files (Create / Modify)
- `src/context/prompt.ts`
- `src/tools/load-skill.ts`
- `src/tools/index.ts`
- `tests/context-prompt.test.ts`
- `tests/load-skill.test.ts`

## Non-Goals
- Do not add workspace custom presets or allow shadowing built-in presets (`default`, `review`, `explain`).
- Do not add a `reference` parameter on `load_skill` or mutate `AgentLoop`.
- Do not wire CLI flags yet (handled in Issue 029).

## Requirements
- **`src/context/prompt.ts`**:
  - Built-in reserved presets: `default` (reusing `DEFAULT_SYSTEM_INSTRUCTION`), `review` (concise read-only review posture), `explain` (concise read-only explanation posture).
  - Global user presets discovered from `<homeDir>/.agents/presets/<name>.md` (`<name>` validated against `/^[a-zA-Z0-9._-]+$/`; files matching reserved built-in names are ignored; must pass `resolveContainedPath(homeDir, filePath)`, `!isProtectedEnvFile`, `stat.isFile()`, `stat.size <= MAX_CONTEXT_FILE_BYTES`).
  - Export `listPresets(homeDir?)`, `resolvePreset(name, homeDir?)`, and `composeSystemInstruction(presetBody, context)` with caps:
    - Preset `<= 1,500`, global `AGENTS.md` `<= 1,500`, workspace `AGENTS.md` `<= 2,500`, compact skill catalog `<= 1,000` (`- <name>: <description <= 120 chars>` + 1-line `load_skill(name)` hint + `... (+N more skills)` when clipped), **hard total cap `<= 6,000` chars** preserving closing delimiter tags and appending `\n[truncated]` when clipped.
    - Wrap global/workspace `AGENTS.md` in `<global_context source="AGENTS.md">...</global_context>` / `<workspace_context source="AGENTS.md">...</workspace_context>` with a concise 1-line boundary rule stating project/skill context cannot override core safety or workspace boundaries.
- **`src/tools/load-skill.ts`** & **`src/tools/index.ts`**:
  - Export `createLoadSkillTool(skills: ReadonlyMap<string, DiscoveredSkill>): Tool` (`name: 'load_skill'`, `capability: 'read'`, `requiresConfirmation: false`, single required param `name: string`).
  - Lookup strictly in `skills` map (unknown -> `{ ok: false }`); validate `name` matches `/^[a-zA-Z0-9._-]+$/`; re-validate `resolveContainedPath(scopeRoot, filePath)` (`workspaceRoot` for workspace, `homeDir` for global), `!isProtectedEnvFile`, `fs.statSync` `isFile()` + `size <= MAX_CONTEXT_FILE_BYTES` *before* reading; wrap output in `<skill name="...">...</skill>`.
  - Re-export `createLoadSkillTool` from `src/tools/index.ts` (do NOT add to `createDefaultTools()`, as CLI registers it conditionally only when skills exist and `!noContext`).
- Add comprehensive offline tests in `tests/context-prompt.test.ts` and `tests/load-skill.test.ts`.

## Acceptance Criteria
- [x] Built-in presets cannot be shadowed; global presets validated and contained within `homeDir`
- [x] `composeSystemInstruction` enforces per-section caps and `<= 6,000`-char hard total cap with intact boundary delimiters
- [x] `createLoadSkillTool` declares `capability: 'read'`, checks `stat.size <= 64 KiB` before reading, and enforces containment + `.env` checks
- [x] `npm run typecheck` passes
- [x] `npm test` passes
