---
name: session-handoff
description: >-
  Use this skill when wrapping up a coding session, switching sessions, or
  creating a concise session handoff note in logs/YYYY-MM-DD.md so the next
  session can resume cleanly.
---

# Session Handoff Runbook

Use this procedure to record a concise handoff summary in `logs/YYYY-MM-DD.md` before ending or switching sessions.

## Procedure

1. **Determine Target File (Local Date, One File Per Day)**
   - Use today's local calendar date formatted as `YYYY-MM-DD`.
   - Target path: `logs/YYYY-MM-DD.md` (create the `logs/` directory if it does not exist).
   - If `logs/YYYY-MM-DD.md` already exists, **append** a new timestamped heading (e.g., `## Session HH:MM`) rather than overwriting earlier entries from the same day.
   - If creating a new file, start with `# Session Handoff — YYYY-MM-DD` followed by `## Session HH:MM`.

2. **Keep Each Entry Concise (< 40 lines)**
   Use these four sections so the next session can pick up immediately:
   - **Done**: completed tasks, commits, and verification status (lint/typecheck/tests).
   - **In Progress / Open**: unfinished work, active issues, and uncommitted changes.
   - **Decisions & Context**: key technical decisions, assumptions, or blockers.
   - **Next Actions**: 1–3 concrete steps to start immediately in the next session.

3. **Security & Token Discipline**
   - **Never** include secrets, API keys, `.env` values, tokens, or raw conversation transcripts.
   - Keep entries factual and brief; the `SessionStart` hook caps injected handoff content at 4000 characters.
   - Keep `logs/` out of project commits unless the repository explicitly tracks session logs.
