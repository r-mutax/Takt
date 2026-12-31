---
name: issue-planner
description: >-
  Use this skill when planning a new feature, improvement, or fix in Takt and
  breaking it down into small, parallel-safe issues. Supports switchable issue
  backends: local files under issues/ (default) or GitHub Issues via gh CLI.
---

# Issue Planner Runbook

Follow this procedure when turning an approved spec, user idea, or roadmap item into actionable issues in Takt.

## Issue Backend Selection (`files` default | `gh`)

Determine the issue backend using this precedence:
1. **Explicit user request** (e.g., "`gh` / GitHub Issues で管理", "ローカルファイル / `issues/` で管理").
2. **Repository convention** in `AGENTS.md` (e.g., `Issue Backend: gh` or `Issue Backend: files`).
3. **Default**: **`files`** (local Markdown files under `issues/NNN-<kebab-case-slug>.md`).

### `gh` Backend Prerequisite Check (Only When `gh` Is Selected)
Before creating or listing issues in `gh` mode:
1. Check whether `gh` is installed: run `gh --version`.
2. **If `gh` is not installed**, install GitHub CLI (`gh`) first (ask for confirmation if elevated permissions or package installation is needed):
   - Windows: `winget install --id GitHub.cli -e` (fallback: `scoop install gh` or `choco install gh`)
   - macOS: `brew install gh`
   - Linux: install via the distro package manager (`apt` / `dnf` / official GitHub CLI package repository)
   - Re-verify with `gh --version` (refresh shell/PATH if needed).
3. Verify authentication and target repository:
   - Run `gh auth status`; if unauthenticated, run `gh auth login` (or ask the user to complete interactive auth).
   - Run `gh repo view` to confirm the current repository has a valid GitHub remote.

## Steps

1. **Gather Minimal Context**
   - Read `AGENTS.md` to learn architecture rules, configured `Issue Backend`, and verification commands.
   - Load existing issue numbering/context:
     - **`files` mode (default)**: Check `issues/` (create it if needed) to determine the next issue number (`NNN`). Use `issues/_TEMPLATE.md` if present; otherwise use [issue-template.md](./references/issue-template.md).
     - **`gh` mode**: Complete the `gh` Prerequisite Check above and optionally inspect open issues (`gh issue list --limit 20`) to avoid duplicates.
   - Read relevant spec docs (e.g., `consider/*.md`, `docs/architecture.md`, `docs/roadmap.md`) and only the specific source files affected by the change.

2. **Clarify Scope Before Creating Issues**
   - If key requirements or architectural choices have real ambiguity (e.g., UX shape, breaking changes, package layout), ask concise clarifying questions first.
   - Do not invent speculative features outside what the user or approved spec asked for.

3. **Decompose Into Small, Parallel-Safe Issues**
   - Follow Takt's core philosophy: minimal, strict TypeScript, token-efficient, offline-testable (zero real API calls in unit tests).
   - Aim for **1 issue = 3–6 target files** including focused unit tests.
   - When creating multiple issues, ensure issues without a dependency (`Depends On`) have **disjoint Target Files** so `issue-worker` subagents can execute them in parallel safely.
   - Choose `Complexity Tier`:
     - `light` (subagent model: `flash`) — well-specified single-module implementation, tests, or docs.
     - `standard` (subagent model: `inherit`) — cross-cutting architecture, security/concurrency-sensitive changes, or complex refactors.

4. **Draft & Persist Issues**
   - Every issue must include:
     - **Metadata**: `Status: todo`, `Complexity Tier` (`light` | `standard`), `Depends On`
     - **Goal**: 1–2 sentences
     - **Reference Files**: exact minimal files the implementer needs to read
     - **Target Files**: exact files to create or modify
     - **Non-Goals**: explicit out-of-scope items to prevent over-engineering
     - **Requirements**: concrete, testable behavior and contracts
     - **Acceptance Criteria**: verifiable checkboxes including `npm run typecheck` and `npm test` (and `npm run build` when CLI/packaging/extension is affected)
   - **`files` mode (default)**:
     - Create `issues/NNN-<kebab-case-slug>.md` with `Status: todo`.
   - **`gh` mode**:
     - Create each issue via `gh issue create --title "<Short Title>" --body-file <temp-body-file>` (or pass body safely without shell-escaping corruption), referencing upstream GitHub Issue `#NNN` numbers in `Depends On`.
     - Never include secrets, `.env` values, or private local paths in GitHub Issue bodies.

5. **Present Plan for Human Go/No-Go**
   - Summarize the created/proposed issues in a short table: Issue ID (`NNN` or `#NNN`), Title, Backend (`files` / `gh`), Depends On, Complexity Tier, and Parallel Group.
   - Wait for the user's approval before starting implementation.
