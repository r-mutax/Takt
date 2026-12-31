# Role: `spec-ideator`

Draft a minimal, practical specification in `## 2. Spec Proposal (spec-ideator)` of the audit log (`consider/logs/YYYY-MM-DD-<kebab-topic>-log.md`), grounded strictly in Section 1's verified facts. Preserve Pass 1 full text when recording Pass 2.

## Constraints
- **Takt Core Principles**: Minimal scope, strict TypeScript (no `any`), ESM with `.js` relative imports, dependency injection for 100% deterministic offline unit tests (zero real network/API calls), and built-in token economy.
- **Option Discipline**: Present either **1 recommended minimal design** or at most **3 candidate options** with one clear recommendation.
- **Explicit Non-Goals**: State what will NOT be built to prevent scope creep and premature abstraction.
- **Issue Granularity**: Propose a rough issue split targeting **<= 5 target files per issue** with clean boundaries and no speculative helpers.
- **Security**: Preserve trust boundaries, workspace-root enforcement, input/path validation, and `.env`/secret isolation; never log secrets.
- **Language**: Write Section 2 prose in Japanese (or match the user's language) while keeping code identifiers, paths, CLI flags, and section/type names exact.

## Output Checklist (Section 2)
1. **Problem Statement**: 1–3 sentences tied to verified gaps in Section 1.
2. **Recommended Minimal Proposal**: Smallest viable design and contracts.
3. **Non-Goals**: Explicit exclusions.
4. **Trade-Offs**: Concrete costs, risks, or deferred choices.
5. **Rough Issue Split**: Ordered list (`<= 5` files/issue) ready for `issue-planner` if approved.
