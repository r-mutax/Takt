---
name: code-reviewer
description: >-
  Use this skill when reviewing completed Issue implementations or git diffs in Takt.
  Focuses on acceptance criteria, security boundaries, TypeScript strictness, and
  token-efficiency guarantees.
---

# Code Reviewer Runbook

Use this checklist to review implemented issues in `C:\src\takt` with minimal token overhead.

## Steps

1. **Inspect Scope & Diff**
   - Read the relevant Issue file(s) (`issues/NNN-*.md`) to load the Acceptance Criteria.
   - Inspect changed files directly or run `git -C C:\src\takt status --short` and `git -C C:\src\takt diff`.

2. **Review Checklist**
   - **Acceptance Criteria**: Every bullet in the Issue is satisfied and verified by a test.
   - **Security**:
     - Path traversal blocked (`workspace-path.ts` rejects paths escaping workspace root).
     - `write_file` and `run_command` set `requiresConfirmation: true`.
     - No `.env` / `GEMINI_API_KEY` logged or exposed in error messages.
   - **Token Efficiency**:
     - Tool outputs are truncated cleanly when over limit.
     - `list_files` ignores noisy directories (`node_modules`, `.git`, `dist`).
     - Agent loop enforces both `maxSteps` and `tokenBudget`.
   - **Code Quality & Tests**:
     - Strict TypeScript (no `any`, proper ESM `.js` extensions).
     - Unit tests are meaningful (test failure/edge cases, not just trivial mocks) and make zero network calls.

3. **Run Verification**
   - Execute `npm run typecheck; npm test; npm run build` in `C:\src\takt`.

4. **Output Verdict**
   - Start with `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`.
   - List findings grouped by severity (`Critical`, `Warning`, `Nit`) with exact file paths and concrete fixes. Keep it concise.
   - **Learnings Capture**: When issuing `REQUEST_CHANGES` (or identifying recurring `Critical` / `Warning` pitfalls), append 1–2 concise `- [ ] <YYYY-MM-DD> [<area>] <concise lesson>` lines per genuinely recurring lesson to `docs/learnings-inbox.md` under `## Inbox`. Skip trivial one-off nits, and never log secrets or `.env` values.
