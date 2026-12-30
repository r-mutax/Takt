# Spec Exploration: <Topic Title>

- **Status**: exploring | in_review | approved | rejected
- **Date**: YYYY-MM-DD
- **Topic**: <kebab-topic>
- **Related Issues**: none | issues/NNN-*.md

## 1. Research Notes (spec-researcher)
<!-- Verified facts only. Cite exact file paths, contracts, constraints, and gaps. No speculation. -->

- **Affected Code Paths**:
  - `src/...` — ...
- **Existing Contracts & Constraints**:
  - ...
- **Verified Gaps / Unknowns**:
  - ...

## 2. Spec Proposal (spec-ideator)
<!-- Minimal design aligned with Takt principles (strict TS, ESM, offline-testable, token-efficient). -->

- **Problem Statement**:
  - ...
- **Recommended Minimal Proposal** (or max 3 concise options with 1 recommendation):
  - ...
- **Non-Goals**:
  - ...
- **Trade-Offs**:
  - ...
- **Rough Issue Split** (target <= 5 target files per issue):
  1. `Issue A`: ...

## 3. Spec Review (spec-reviewer)
<!-- Critical review of scope, necessity, security, and token economy. Preserve Pass 1 / Pass 2 review history. -->

- **Verdict**: APPROVE | REVISE | REJECT
- **Necessity & Scope Check**:
  - ...
- **Security & Token-Economy Impact**:
  - ...
- **Simplification Suggestions**:
  - ...

## 4. Final Specification (最終決定仕様)
<!-- Populated only after spec-reviewer returns APPROVE. Clean, consolidated specification of what will be built (without revision history noise), ready for Human Go / No-Go and issue-planner. -->

- **最終スコープ・概要**:
  - ...
- **確定コントラクト・挙動**:
  - ...
- **セキュリティ・トークン効率の不変条件**:
  - ...
- **Non-Goals（対象外）**:
  - ...
- **Issue 分割案**（1 Issue <= 5 ファイル目安）:
  1. `Issue A`: ...

## 5. Human Decision (Go / No-Go)
- **Decision**: pending | approved | rejected
- **Rationale**:
  - ...
- **Promoted Artifacts**:
  - `issues/NNN-*.md` / `docs/adr/NNNN-*.md`
