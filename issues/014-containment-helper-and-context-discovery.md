# Issue 014: Shared Containment Helper & Agent Context Discovery (`AGENTS.md` + Skills)

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Extract a reusable symlink-safe `resolveContainedPath(rootDir, targetPath)` helper and implement zero-dependency discovery for global (`$HOME/.agents/`) and workspace (`AGENTS.md`, `.agents/skills/*/SKILL.md`) context with YAML block-scalar frontmatter parsing.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-presets-and-shared-skills.md`
- `src/tools/workspace-path.ts`
- `tests/workspace-path.test.ts`
- `.agents/skills/code-reviewer/SKILL.md`

## Target Files (Create / Modify)
- `src/tools/workspace-path.ts`
- `src/context/discovery.ts`
- `tests/workspace-path.test.ts`
- `tests/context-discovery.test.ts`

## Non-Goals
- Do not relax `resolveWorkspacePath` or `read_file` outside `workspaceRoot`.
- Do not add any YAML npm package or recursive monorepo scanning.
- Do not modify `src/cli.ts`, `src/config.ts`, or `src/core/agent-loop.ts`.

## Requirements
- **`src/tools/workspace-path.ts`**:
  - Extract and export `resolveContainedPath(rootDir: string, targetPath: string): string` enforcing non-empty string checks, NUL-byte rejection, lexical containment (case-insensitive on `win32`), and `fs.realpathSync` containment via `resolveRealCandidate`.
  - Reuse `resolveContainedPath` inside `resolveWorkspacePath` with zero behavioral regressions.
- **`src/context/discovery.ts`**:
  - Export `MAX_CONTEXT_FILE_BYTES = 64 * 1024`, `DiscoveredSkill`, `DiscoveredContext`, `resolveHomeDir(env?, explicitHomeDir?)`, `parseSkillFrontmatter(content, fallbackName)`, and `discoverAgentContext(options)`.
  - `resolveHomeDir`: when `explicitHomeDir !== undefined`, return `path.resolve(explicitHomeDir)` if non-empty or `undefined` if `''` (hermetic tests); otherwise `env.HOME?.trim() || env.USERPROFILE?.trim() || safeOsHomedir()`.
  - Containment & safety checks on every discovered file:
    - Workspace files (`<workspaceRoot>/AGENTS.md`, `<workspaceRoot>/.agents/skills/<dir>/SKILL.md`): `resolveContainedPath(workspaceRoot, filePath)`, `!isProtectedEnvFile(resolved)`, `stat.isFile()`, `stat.size <= MAX_CONTEXT_FILE_BYTES`.
    - Global files (`<homeDir>/.agents/AGENTS.md`, `<homeDir>/.agents/skills/<dir>/SKILL.md`): `resolveContainedPath(homeDir, filePath)` (allows dotfiles symlinks inside `<homeDir>` while blocking escapes outside `<homeDir>`), `!isProtectedEnvFile(resolved)`, `stat.isFile()`, `stat.size <= MAX_CONTEXT_FILE_BYTES`.
  - Deduplicate global vs workspace `AGENTS.md` via `fs.realpathSync`.
  - Skills scanned 1 directory level deep; workspace skill overrides global skill on exact `name` match.
  - Zero-dep frontmatter parser: parses leading `---\r?\n...\r?\n---` supporting single-line `key: value` (stripping matching quotes) AND YAML block scalars (`>`, `>-`, `|`, `|-`) via indented continuation lines so Takt's own `.agents/skills/*/SKILL.md` (`description: >-`) parse cleanly. Validate `name` against `/^[a-zA-Z0-9._-]+$/` (rejecting path separators or `..`); collapse `description` to single line `<= 120` chars (falling back to first non-empty non-heading line).
- Add unit tests in `tests/workspace-path.test.ts` and `tests/context-discovery.test.ts` (including block-scalar frontmatter, workspace-wins collision, `explicitHomeDir: ''` isolation, `AGENTS.md` dedup, symlink escapes, `.env` rejection, and `> 64 KiB` skipping).

## Acceptance Criteria
- [x] `resolveContainedPath` exported and reused by `resolveWorkspacePath`
- [x] `parseSkillFrontmatter` cleanly parses Takt's own `description: >-` `SKILL.md` format
- [x] Workspace vs global symlink containment, `.env`, `isFile()`, and `64 KiB` guards enforced and tested
- [x] `npm run typecheck` passes
- [x] `npm test` passes
