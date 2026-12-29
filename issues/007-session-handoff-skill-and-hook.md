# Issue 007: Session Handoff Skill (`logs/YYYY-MM-DD.md`) and SessionStart Loader Hook

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 006

## Goal
Add a session-switching handoff skill that writes/updates a daily handoff log (`logs/YYYY-MM-DD.md`, one file per day) and a `SessionStart` hook that automatically loads today's handoff file (or yesterday's if today's does not exist) when starting a new session.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `.agents/hooks.json`
- `.agents/scripts/check-learnings-inbox.mjs`
- `.agents/skills/issue-planner/SKILL.md`

## Target Files (Create / Modify)
- `.agents/skills/session-handoff/SKILL.md`
- `.agents/scripts/load-handoff.mjs`
- `.agents/hooks.json`
- `AGENTS.md`
- `tests/session-handoff-hook.test.ts`

## Non-Goals
- Do NOT auto-generate handoff files on `Stop` hook (handoff creation is explicitly triggered by the user when wrapping up or switching sessions).
- Do NOT store secrets, `.env` values, or raw transcripts in `logs/YYYY-MM-DD.md`.
- Do NOT modify Takt runtime TypeScript files under `src/`.

## Requirements
1. **`.agents/skills/session-handoff/SKILL.md`**:
   - Valid YAML frontmatter (`name: session-handoff`, clear third-person `description` explaining when to use it: wrapping up a session, switching sessions, or creating a handoff note).
   - Procedure:
     - Determine today's local date (`YYYY-MM-DD`) and target file `logs/YYYY-MM-DD.md` (create `logs/` directory if missing).
     - **One file per day**: if `logs/YYYY-MM-DD.md` already exists, append a new timestamped session entry (e.g., `## Session HH:MM`) rather than overwriting earlier notes from the same day.
     - Keep each handoff concise (< 40 lines) with structured sections:
       - **Done** (completed tasks, commits, test status)
       - **In Progress / Open** (unfinished work, active issues, uncommitted changes)
       - **Decisions & Context** (key decisions or blockers needed by the next session)
       - **Next Actions** (concrete 1–3 steps to start immediately in the next session)
     - Remind the agent never to include secrets or `.env` values.
2. **`.agents/scripts/load-handoff.mjs`**:
   - Node ESM script reading JSON payload from `stdin` and resolving workspace root (`payload.workspacePaths?.[0] ?? payload.cwd ?? path.resolve(import.meta.dirname, '..', '..')`).
   - Computes local calendar dates (NOT UTC) for `today` (`YYYY-MM-DD`) and `yesterday` (`YYYY-MM-DD`), supporting an optional `TAKT_HANDOFF_DATE` (`YYYY-MM-DD`) env override for deterministic unit testing.
   - Lookup order:
     1. `logs/<today>.md` (if present and non-empty)
     2. Otherwise `logs/<yesterday>.md` (if present and non-empty)
     3. Otherwise output `{}` and exit `0`.
   - Cap injected file content cleanly at 4000 characters (preserving the tail — most recent session entries — with a clear truncation notice if exceeded) to protect token budget.
   - Output strict Antigravity `SessionStart` protojson to `stdout`:
     ```json
     {
       "injectSteps": [
         {
           "systemMessage": {
             "systemMessage": "Loaded session handoff from logs/<date>.md:\n\n<content>"
           }
         }
       ]
     }
     ```
   - Fail-open (`{}`) on any read/parse error.
3. **`.agents/hooks.json`**:
   - Preserve existing `secret-guard` and `learnings-inbox-reminder` entries.
   - Add `session-handoff-loader` with `"enabled": true` and a flat `SessionStart` array executing `node ./scripts/load-handoff.mjs` (`timeout: 5`).
4. **`AGENTS.md`**:
   - Register `session-handoff` under `## Skills (Load On Demand)` (1 line).
   - Add `logs/` to `## Architecture Map` (1 line: daily session handoff logs).
5. **`tests/session-handoff-hook.test.ts`**:
   - Test `node .agents/scripts/load-handoff.mjs` with `TAKT_HANDOFF_DATE=2026-12-30` and temp workspaces:
     - Neither today nor yesterday exists -> returns `{}`
     - Only yesterday (`logs/2026-12-29.md`) exists -> loads yesterday's file
     - Both today (`logs/2026-12-30.md`) and yesterday exist -> prefers today's file
     - Oversized handoff file (> 4000 chars) -> truncates cleanly while preserving the most recent tail content.

## Acceptance Criteria
- [x] `.agents/skills/session-handoff/SKILL.md` exists and is registered in `AGENTS.md`
- [x] `.agents/scripts/load-handoff.mjs` prefers today's `logs/YYYY-MM-DD.md`, falls back to yesterday's, and caps output length
- [x] `.agents/hooks.json` registers `session-handoff-loader` under `SessionStart` alongside existing hooks
- [x] `npm run typecheck` passes
- [x] `npm test` passes
