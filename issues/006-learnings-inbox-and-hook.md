# Issue 006: Learnings Inbox, Reviewer Feedback Rule, and SessionStart Reminder Hook

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Establish a low-noise two-stage learning capture workflow (`docs/learnings-inbox.md`), instruct `code-reviewer` to record recurring findings into the inbox, and add a `SessionStart` hook that notifies when more than 5 unprocessed items accumulate.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `.agents/hooks.json`
- `.agents/scripts/guard-secrets.mjs`
- `.agents/skills/code-reviewer/SKILL.md`

## Target Files (Create / Modify)
- `docs/learnings-inbox.md`
- `.agents/skills/code-reviewer/SKILL.md`
- `.agents/scripts/check-learnings-inbox.mjs`
- `.agents/hooks.json`
- `tests/learnings-inbox-hook.test.ts`

## Non-Goals
- Do NOT auto-edit `AGENTS.md` or any `SKILL.md` automatically at runtime; promotion from the inbox stays human-approved.
- Do NOT add `Stop` or `PostToolUse` hooks in this issue.
- Do NOT modify Takt runtime TypeScript files under `src/`.

## Requirements
1. **`docs/learnings-inbox.md`**:
   - Create a concise Markdown staging file with a short usage note (Stage 1: auto-capture to Inbox -> Stage 2: human-approved promotion to `AGENTS.md` / `.agents/skills/` / `docs/adr/`).
   - Include an `## Inbox` section using `- [ ] <YYYY-MM-DD> [<area>] <concise lesson>` item format (plus a `## Promoted / Archived` section).
   - Seed with 0 active items (or a commented HTML example only, so the initial active count is `0`).
2. **`.agents/skills/code-reviewer/SKILL.md`**:
   - Add a concise rule in Step 4 (Output Verdict / Follow-up): when issuing `REQUEST_CHANGES` (or finding recurring `Critical` / `Warning` pitfalls), append 1–2 concise `- [ ] ...` lines per genuinely recurring lesson to `docs/learnings-inbox.md` under `## Inbox` (skip trivial one-off nits; never log secrets or `.env` values).
3. **`.agents/scripts/check-learnings-inbox.mjs`**:
   - Node ESM script matching `.agents/scripts/guard-secrets.mjs` conventions (reads JSON payload from `stdin`, resolves workspace root from `payload.workspacePaths?.[0] ?? payload.cwd ?? path.resolve(import.meta.dirname, '..', '..')`).
   - Reads `docs/learnings-inbox.md` if it exists; counts active `- [ ] ` items under `## Inbox` (ignoring HTML comments and `## Promoted / Archived`).
   - If active count `> 5` (threshold = 5), outputs strict Antigravity `SessionStart` protojson to `stdout`:
     ```json
     {
       "injectSteps": [
         {
           "systemMessage": {
             "systemMessage": "Learnings inbox notice: docs/learnings-inbox.md has <N> unprocessed items (> 5). Consider reviewing and promoting recurring lessons into skills, AGENTS.md, or docs/adr/."
           }
         }
       ]
     }
     ```
   - Otherwise (missing file, parse error, or count `<= 5`), outputs `{}` and exits `0` (fail-open).
4. **`.agents/hooks.json`**:
   - Keep existing `secret-guard` intact.
   - Add a `learnings-inbox-reminder` hook entry with `"enabled": true` and a flat `SessionStart` array (no `matcher` wrapper):
     ```json
     "learnings-inbox-reminder": {
       "enabled": true,
       "SessionStart": [
         {
           "type": "command",
           "command": "node ./scripts/check-learnings-inbox.mjs",
           "timeout": 5
         }
       ]
     }
     ```
5. **`tests/learnings-inbox-hook.test.ts`**:
   - Test executing `node .agents/scripts/check-learnings-inbox.mjs` against temp workspaces via `child_process.execFile`:
     - Missing `docs/learnings-inbox.md` -> returns `{}`
     - 5 active items -> returns `{}` (threshold is strictly `> 5`)
     - 6 active items -> returns valid `injectSteps[0].systemMessage.systemMessage` containing `6` and `docs/learnings-inbox.md`
     - Checked `- [x]` items and items under `## Promoted / Archived` are not counted as active.

## Acceptance Criteria
- [x] `docs/learnings-inbox.md` exists with clear `## Inbox` format and 0 active items initially
- [x] `.agents/skills/code-reviewer/SKILL.md` instructs recording recurring Critical/Warning findings into `docs/learnings-inbox.md`
- [x] `.agents/scripts/check-learnings-inbox.mjs` and `.agents/hooks.json` follow the Antigravity `SessionStart` schema cleanly
- [x] `npm run typecheck` passes
- [x] `npm test` passes
