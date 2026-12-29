---
name: issue-planner
description: >-
  Use this skill when the user wants to plan a new feature, improvement, or fix
  in Takt and break it down into well-scoped local issues under issues/.
---

# Issue Planner Runbook

Follow this procedure when turning a user's idea or roadmap item into actionable issues in `C:\src\takt\issues/`.

## Steps

1. **Gather Minimal Context**
   - Read `AGENTS.md`, `issues/_TEMPLATE.md`, and list existing files in `issues/` to determine the next issue number (`NNN`).
   - Read `docs/roadmap.md` or `docs/architecture.md` if present and relevant.
   - Read only the specific source files affected by the requested feature.

2. **Clarify Scope Before Writing Issues**
   - If key requirements or architectural choices have real ambiguity (e.g., UX shape, breaking changes, package layout), ask concise clarifying questions first.
   - Do not invent speculative features outside what the user asked for.

3. **Decompose Into Small, Parallel-Safe Issues**
   - Follow Takt's core philosophy: minimal, strict TypeScript, token-efficient, offline-testable.
   - Aim for **1 issue = 3–6 target files** including focused unit tests.
   - When creating multiple issues, ensure issues without a dependency (`Depends On`) have **disjoint Target Files** so `issue-worker` subagents can execute them in parallel safely.
   - Choose `Model Recommendation`:
     - `flash` — well-specified implementation, tests, docs, or single-module changes.
     - `inherit` — cross-cutting architecture, tricky concurrency/security changes, or ambiguous refactors.

4. **Draft Issue Files Using `issues/_TEMPLATE.md`**
   - Create `issues/NNN-<kebab-case-slug>.md` with `Status: todo`.
   - Always include:
     - **Reference Files**: exact minimal files the worker needs to read.
     - **Target Files**: exact files to create or modify.
     - **Non-Goals**: explicit out-of-scope items to prevent over-engineering.
     - **Requirements**: concrete, testable behavior and contracts.
     - **Acceptance Criteria**: verifiable checkboxes including `npm run typecheck` and `npm test` (and `npm run build` if CLI/packaging is affected).

5. **Present Plan for Human Go/No-Go**
   - Summarize the created/proposed issues in a short table: Issue ID, Title, Depends On, Model, and Parallel Group.
   - Wait for the user's approval before starting implementation.
