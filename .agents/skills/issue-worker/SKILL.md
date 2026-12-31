---
name: issue-worker
description: >-
  Use this skill when assigned to implement an issue from either local
  issues/NNN-*.md files (default) or GitHub Issues via gh CLI in Takt. Ensures
  token-efficient context loading, strict scope discipline, offline
  verification, and concise reporting.
---

# Issue Worker Runbook

Follow this procedure when implementing an assigned issue in Takt.

## Issue Backend Selection (`files` default | `gh`)

Determine how to load and track the assigned issue:
1. **Explicit assignment / format**:
   - Local file path (e.g., `issues/012-foo.md`) -> **`files` mode**.
   - GitHub Issue number/URL (e.g., `#42`, `https://github.com/.../issues/42`) or explicit `gh` instruction -> **`gh` mode**.
2. **Repository convention** in `AGENTS.md` (`Issue Backend: gh` or `Issue Backend: files`).
3. **Default**: **`files`** (`issues/NNN-*.md`).

### `gh` Prerequisite Check (Only When `gh` Is Selected)
- Run `gh --version`.
- **If `gh` is not installed**, install GitHub CLI (`gh`) first (confirm if elevated permission is needed):
  - Windows: `winget install --id GitHub.cli -e` (fallback: `scoop install gh` or `choco install gh`)
  - macOS: `brew install gh`
  - Linux: distro package manager (`apt` / `dnf` / official GitHub CLI repo)
- Verify `gh auth status` (run `gh auth login` if not authenticated).

## Steps

1. **Read Only What You Need (Token & Context Discipline)**
   - Load the assigned issue:
     - **`files` mode (default)**: Read `issues/NNN-*.md`.
     - **`gh` mode**: Run `gh issue view <number>` to read the issue title, body, labels, and comments.
   - Read `AGENTS.md` and only the files listed under **Reference Files** / **Target Files** in the issue.
   - If the issue touches core contracts or tool interfaces, also read `.agents/skills/takt-architecture/SKILL.md`.
   - Do **not** scan unrelated directories or dependency/build folders (`node_modules/`, `dist/`, `coverage/`).

2. **Update Issue Status**
   - **`files` mode (default)**: Change `Status: todo` to `Status: in_progress` in `issues/NNN-*.md` before editing source files.
   - **`gh` mode**: If the repository uses status labels (e.g., `in-progress`), add the label via `gh issue edit <number> --add-label in-progress` (skip silently if the label does not exist); do not spam noisy comments.

3. **Implement Within Scope**
   - Edit or create only the files listed in the issue's **Target Files** (unless a small internal helper is strictly required, in which case note why).
   - Follow ESM `.js` extension imports and strict TypeScript rules (no `any`).
   - Write focused Vitest unit tests covering happy paths, edge cases, and error/safety paths. Never make live external network or paid API calls in unit tests.
   - Never read, hardcode, or log `.env` values, credentials, or secrets.

4. **Verify Before Reporting**
   - Run the verification commands specified in the issue's **Acceptance Criteria** (at minimum `npm run typecheck; npm test`, plus `npm run build` when relevant).
   - Fix all type errors and test failures before finishing.

5. **Finalize Status & Concise Report**
   - **`files` mode (default)**: Update the issue file status to `Status: in_review`.
   - **`gh` mode**: Update status label if the repository uses one (e.g., `in-review`), or leave closing to the PR/human review gate; only post a `gh issue comment` if requested or established by repository rules (never include secrets).
   - Return a short structured summary:
     - **Issue** (file path or `#number`)
     - **Files changed/created** (paths only)
     - **Verification results** (commands run and pass/fail counts)
     - **Notes / Risks** (1–3 bullets max)
