---
name: issue-worker
description: >-
  Use this skill when assigned to implement a local Issue from the issues/ directory
  in the Takt repository. Ensures token-efficient context loading, strict verification,
  and concise reporting.
---

# Issue Worker Runbook

Follow this procedure when implementing an assigned issue in `C:\src\takt`.

## Steps

1. **Read Only What You Need (Token Discipline)**
   - Read the assigned issue file (`issues/NNN-*.md`).
   - Read `AGENTS.md` and only the files listed under **Reference Files** / **Target Files** in the issue.
   - If the issue touches core contracts or tool interfaces, also read `.agents/skills/takt-architecture/SKILL.md`.
   - Do **not** scan unrelated directories or read `node_modules/`.

2. **Update Issue Status**
   - Change `Status: todo` to `Status: in_progress` in the issue file before editing source files.

3. **Implement Within Scope**
   - Edit or create only the files listed in the issue's **Target Files** (unless a minimal helper is strictly required).
   - Follow ESM `.js` extension imports and strict TypeScript rules (no `any`).
   - Write focused Vitest unit tests covering happy paths, edge cases, and error/safety paths. Never call real external APIs in tests.

4. **Verify Before Reporting**
   - Run from `C:\src\takt`:
     ```powershell
     npm run typecheck; npm test
     ```
   - Fix all type errors and test failures before finishing.

5. **Finalize Status & Concise Report**
   - Update the issue file status to `Status: in_review`.
   - Return a short structured summary to the orchestrator:
     - **Files changed/created** (paths only)
     - **Verification results** (`typecheck` / `test` pass count)
     - **Notes / Risks** (1-3 bullets max)
