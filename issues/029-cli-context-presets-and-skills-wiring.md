# Issue 029: CLI & REPL Context Integration (`--preset`, `--no-context`, `/skills`, `load_skill`)

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 019, 027

## Goal
Wire `--preset` / `TAKT_PRESET`, `--no-context`, global + workspace `AGENTS.md` / skills discovery, bounded system prompt composition, conditional `load_skill` tool registration, 1-line startup context notice, and `/skills` REPL command into Takt CLI.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-presets-and-shared-skills.md`
- `src/types.ts`
- `src/config.ts`
- `src/context/discovery.ts`
- `src/context/prompt.ts`
- `src/tools/load-skill.ts`
- `src/cli.ts`
- `tests/config.test.ts`
- `tests/cli.test.ts`

## Target Files (Create / Modify)
- `src/types.ts`
- `src/config.ts`
- `src/cli.ts`
- `tests/config.test.ts`
- `tests/cli.test.ts`

## Non-Goals
- Do not add mid-session `/preset` switching or mutate `AgentLoop`.
- Do not allow workspace custom presets or shadowing built-in presets.

## Requirements
- **`src/types.ts` & `src/config.ts`**:
  - Add `preset: string` (default `'default'`, `--preset <name>` / `--preset=<name>` > `TAKT_PRESET` env > `'default'`) and `noContext: boolean` (`--no-context`, default `false`) to `TaktConfig` and `loadConfig`.
- **`src/cli.ts`**:
  - Add optional `homeDir?: string` to `CliIo` (when `io` is provided in tests and `homeDir` is omitted, default `homeDir` to `''` or explicit `io?.homeDir` — WAIT: ensure existing tests passing `io` with `env: { GEMINI_API_KEY: '...' }` stay hermetic and never accidentally read the developer's real `~/.agents/`! Passing `io?.homeDir ?? (io ? '' : undefined)` keeps tests 100% hermetic while real CLI resolves `env.HOME || env.USERPROFILE || os.homedir()`!).
  - Discover context via `discoverAgentContext` (skipped when `config.noContext === true`), resolve active preset via `resolvePreset(config.preset, homeDir)` (unknown preset writes clear error listing available presets to `stderr` and exits `1` before LLM calls), and compose `systemInstruction` via `composeSystemInstruction`.
  - Conditionally register `createLoadSkillTool(context.skills)` in `ToolRegistry` ONLY when `!config.noContext && context.skills.size > 0`.
  - Print a concise 1-line startup context notice (in REPL mode, and when `!config.noContext` and any context or non-default preset is loaded) listing active preset and loaded sources (e.g., `[context] preset: review | workspace AGENTS.md, 3 skills`).
  - Register `'/skills'` in `SLASH_COMMANDS`, add optional `skills?: readonly DiscoveredSkill[]` to `SlashCommandDeps`, and implement `/skills` listing discovered skills (`name`, `[workspace]`/`[global]`, short description) or `No skills discovered.`.
  - Update `formatHelpText()` and `formatReplHelp()`.
- Add unit tests in `tests/config.test.ts` and `tests/cli.test.ts` (including `--preset`, `TAKT_PRESET`, unknown preset exit `1`, `--no-context`, conditional `load_skill` registration, `/skills`, and hermetic `homeDir`).

## Acceptance Criteria
- [x] `--preset` / `TAKT_PRESET` and `--no-context` work with fail-fast exit `1` on unknown presets
- [x] `load_skill` registered ONLY when `!noContext && skills.size > 0`
- [x] `/skills` listed in `SLASH_COMMANDS` and REPL; tests remain 100% hermetic from host `~/.agents/`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
