---
name: spec-pipeline
description: >-
  Use this skill when exploring new feature ideas, evaluating candidate specs,
  or running multi-perspective spec research, ideation, and review in consider/
  before creating issues under issues/.
---

# Spec Exploration Pipeline

Orchestrate a bounded three-stage spec exploration (`spec-researcher` -> `spec-ideator` -> `spec-reviewer`) persisted in `consider/`, followed by a mandatory human **Go / No-Go** gate before invoking `issue-planner`.

## Hard Rules

- **Mandatory Human Gate**: Never auto-create `issues/NNN-*.md` until the human explicitly approves Section 4 (`Go / No-Go`).
- **Bounded Revision Loop**: If `spec-reviewer` returns `REVISE`, run at most **1 revision pass** (`spec-ideator` updates Section 2 -> `spec-reviewer` re-checks Section 3). If still unresolved, stop and escalate to the human.
- **Security**: Never read, quote, or log `.env`, API keys, or secrets in `consider/` artifacts or messages.
- **Token Discipline**: Each stage reads only the `consider/` file, its role reference brief, and directly relevant repository paths.

## Runbook

1. **Initialize Artifact**
   - Create `consider/YYYY-MM-DD-<kebab-topic>.md` using `consider/_TEMPLATE.md` (use local date; set `Status: exploring`).

2. **Stage 1 — `spec-researcher` (Read-Only / `flash` or `research` subagent)**
   - Load [researcher.md](./references/researcher.md) and pass the topic + target `consider/` file path.
   - Output: Populate `## 1. Research Notes (spec-researcher)` with verified facts, exact file paths, constraints, and gaps only.

3. **Stage 2 — `spec-ideator` (`flash` or `inherit` subagent)**
   - Load [ideator.md](./references/ideator.md) + Section 1 of the `consider/` file.
   - Output: Populate `## 2. Spec Proposal (spec-ideator)` with a minimal proposal, explicit `Non-Goals`, trade-offs, and a rough issue split (`<= 5` files per issue).

4. **Stage 3 — `spec-reviewer` (`inherit` subagent)**
   - Load [reviewer.md](./references/reviewer.md) + Sections 1–2 of the `consider/` file; update artifact `Status: in_review`.
   - Output: Populate `## 3. Spec Review (spec-reviewer)` with verdict (`APPROVE` | `REVISE` | `REJECT`).
   - If `REVISE`: perform at most **1** revision pass (Stage 2 update -> Stage 3 re-review). If `REJECT`, stop and report findings to the human.

5. **Human Go / No-Go Gate**
   - Present a concise summary of the `consider/` document (verdict, minimal scope, risks, rough issue count) and ask the human for Go / No-Go.
   - Update `## 4. Human Decision (Go / No-Go)` and artifact `Status` (`approved` or `rejected`).
   - **Only after explicit human `approved`**, invoke `.agents/skills/issue-planner/SKILL.md` to create `issues/NNN-*.md` and link them in Section 4.
