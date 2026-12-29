# Issue 009: Spec Exploration Pipeline Skill (`spec-pipeline`) and `consider/` Workspace

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 007

## Goal
Introduce a structured three-role spec exploration pipeline (`spec-researcher` -> `spec-ideator` -> `spec-reviewer` -> Human Go/No-Go) under `.agents/skills/spec-pipeline/` that persists all specification research, proposals, and critical reviews as concise Markdown artifacts in `consider/`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `.agents/skills/issue-planner/SKILL.md`
- `.agents/skills/takt-architecture/SKILL.md`
- `docs/roadmap.md`

## Target Files (Create / Modify)
- `consider/_TEMPLATE.md`
- `.agents/skills/spec-pipeline/SKILL.md`
- `.agents/skills/spec-pipeline/references/researcher.md`
- `.agents/skills/spec-pipeline/references/ideator.md`
- `.agents/skills/spec-pipeline/references/reviewer.md`
- `AGENTS.md`

## Non-Goals
- Do NOT auto-create `issues/NNN-*.md` without explicit human Go/No-Go approval on the `consider/` document.
- Do NOT add new `hooks.json` entries or modify Takt runtime TypeScript files under `src/`.
- Do NOT create 3 separate top-level skill directories (keep a single `spec-pipeline` skill with role briefs in `references/` to minimize always-loaded skill catalog overhead).

## Requirements
1. **`consider/_TEMPLATE.md`**:
   - Standard Markdown template for `consider/YYYY-MM-DD-<kebab-topic>.md` with metadata header (`Status: exploring | in_review | approved | rejected`, `Date`, `Topic`, `Related Issues`) and 4 structured sections used as the handoff interface between roles:
     - `## 1. Research Notes (spec-researcher)` — verified facts, affected code paths, constraints, gaps (no speculation).
     - `## 2. Spec Proposal (spec-ideator)` — problem statement, minimal proposal aligned with Takt principles, explicit `Non-Goals`, trade-offs, and rough issue split (target <= 5 files per issue).
     - `## 3. Spec Review (spec-reviewer)` — verdict (`APPROVE` | `REVISE` | `REJECT`), scope/over-engineering check, security & token-economy impact, simplification suggestions.
     - `## 4. Human Decision (Go / No-Go)` — final decision (`pending` | `approved` | `rejected`), rationale, and links to promoted `issues/NNN-*.md` or `docs/adr/`.
2. **`.agents/skills/spec-pipeline/SKILL.md`**:
   - Valid YAML frontmatter (`name: spec-pipeline`, clear third-person `description` explaining when to use it: exploring new feature ideas, evaluating candidate specs, or running multi-perspective spec research/ideation/review before creating issues).
   - Orchestration runbook:
     1. Create `consider/YYYY-MM-DD-<kebab-topic>.md` from `consider/_TEMPLATE.md` (local date).
     2. Delegate Stage 1 (`spec-researcher`, read-only / `flash` or `research` subagent) with `references/researcher.md` -> fills Section 1 with facts only.
     3. Delegate Stage 2 (`spec-ideator`, `flash` or `inherit` subagent) with `references/ideator.md` + Section 1 -> fills Section 2 under Takt's strict minimalism & token-efficiency constraints.
     4. Delegate Stage 3 (`spec-reviewer`, `inherit` subagent) with `references/reviewer.md` + Sections 1–2 -> fills Section 3 with critical review. If `REVISE`, run at most 1 revision pass (prevent infinite loops).
     5. Stop and present the concise `consider/` summary to the human for **Go / No-Go**. Only after human approval, invoke `issue-planner` to create `issues/NNN-*.md`.
3. **Role Reference Files (`.agents/skills/spec-pipeline/references/`)**:
   - `researcher.md`: strictly factual codebase & constraint survey; cite exact file paths; no feature invention; keep under 40 lines.
   - `ideator.md`: enforce Takt constraints (minimal scope, strict TypeScript, offline-testable, token-efficient, explicit Non-Goals, max 3 candidate options or 1 recommended minimal design).
   - `reviewer.md`: adversarial minimalism & safety reviewer checking (a) Is this truly needed now? (b) Can scope be cut in half? (c) Security / `.env` / workspace / token-cost risks? (d) Clear `APPROVE` / `REVISE` / `REJECT` verdict.
4. **`AGENTS.md`**:
   - Add `consider/` to `## Architecture Map` (1 line: spec exploration, proposals, and review notes before issue creation).
   - Add `spec-pipeline` under `## Skills (Load On Demand)` (1 line).

## Acceptance Criteria
- [x] `consider/_TEMPLATE.md` defines the 4-stage Markdown handoff format (`Research Notes` -> `Spec Proposal` -> `Spec Review` -> `Human Decision`)
- [x] `.agents/skills/spec-pipeline/SKILL.md` and all 3 `references/*.md` role briefs exist with concise, bounded rules (max 1 revision loop, mandatory human Go/No-Go gate)
- [x] `AGENTS.md` documents `consider/` and `spec-pipeline` while staying concise
- [x] `npm run typecheck` passes
- [x] `npm test` passes
