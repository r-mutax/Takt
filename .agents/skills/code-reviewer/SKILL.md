---
name: code-reviewer
description: >-
  Use this skill when reviewing completed Issue implementations (local issues/
  files by default, or GitHub Issues via gh CLI), pull requests, or git diffs
  in Takt. Focuses on acceptance criteria, security boundaries, TypeScript
  strictness, and token-efficiency guarantees.
---

# Code Reviewer Runbook

Use this checklist to review implemented issues or uncommitted diffs in Takt with minimal token overhead.

## Issue Backend Selection (`files` default | `gh`)

- **Default (`files`)**: Read Acceptance Criteria from local `issues/NNN-*.md` files.
- **`gh` mode** (when reviewing a GitHub Issue `#NNN`, PR, or when `Issue Backend: gh` is configured/requested):
  1. Check `gh --version`. If `gh` is not installed, install GitHub CLI (`gh`) first (Windows: `winget install --id GitHub.cli -e`, macOS: `brew install gh`, Linux: distro package manager) and verify `gh auth status`.
  2. Read Acceptance Criteria via `gh issue view <number>` (and PR context via `gh pr view <number>` if applicable).

## Steps

1. **Inspect Scope & Diff**
   - Read `AGENTS.md` and load the relevant Issue Acceptance Criteria (`issues/NNN-*.md` by default, or `gh issue view <number>` in `gh` mode) or spec if present.
   - Inspect changed files directly or run `git status --short` and `git diff` (plus `git diff --cached` if staged changes exist).

2. **Review Checklist**
   - **Acceptance Criteria & Scope**: Every requirement/criterion is satisfied and verified; no unintended changes outside scope.
   - **Security & Trust Boundaries**:
     - External inputs, file paths, and URLs are validated (path traversal and symlink escapes blocked via `workspace-path.ts`, no command injection or SSRF).
     - Destructive or side-effecting operations (`write_file`, `edit_file`, `run_command`) preserve appropriate safeguards/confirmations (`requiresConfirmation: true`).
     - No `.env`, `GEMINI_API_KEY`, credentials, tokens, or secrets are logged, committed, or leaked in error messages.
   - **Token Efficiency & Bounds**:
     - Tool outputs, buffers, loops, and network/file operations have sensible bounds and clean truncation/error handling.
     - Noisy/ignored directories (`node_modules`, `.git`, `dist`, `.gitignore`/`.taktignore`) are not accidentally scanned or committed.
     - Agent loop enforces both `maxSteps` and `tokenBudget`.
   - **Code Quality & Tests**:
     - Strict TypeScript (no `any`, proper ESM `.js` extensions, no speculative abstractions).
     - Unit tests exercise real failure modes and edge cases (not trivial tautologies) and make zero live external network calls.

3. **Run Verification**
   - Execute `npm run typecheck; npm test; npm run build` (and extension checks if `extensions/vscode/` was modified).

4. **Output Verdict**
   - Start with `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`.
   - List findings grouped by severity (`Critical`, `Warning`, `Nit`) with exact file paths, line references, and concrete fixes. Keep it concise.
   - **Learnings Capture**: When issuing `REQUEST_CHANGES` (or identifying recurring `Critical` / `Warning` pitfalls), append 1–2 concise `- [ ] <YYYY-MM-DD> [<area>] <concise lesson>` lines per genuinely recurring lesson to `docs/learnings-inbox.md` under `## Inbox`. Skip trivial one-off nits, and never log secrets or `.env` values.
