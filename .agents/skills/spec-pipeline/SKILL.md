---
name: spec-pipeline
description: >-
  Use this skill when exploring new feature ideas, evaluating candidate specs,
  or running multi-perspective spec research, ideation, and review in consider/
  before creating implementation issues (local issues/ files by default, or
  GitHub Issues via gh CLI).
---

# Spec Exploration Pipeline

Orchestrate a bounded three-stage specification workflow (`spec-researcher` -> `spec-ideator` -> `spec-reviewer`) persisted as two separated files under `consider/`: a concise human-facing main specification and a full audit log. End with a mandatory human **Go / No-Go** gate before invoking the `issue-planner` skill.

## Hard Rules

- **Mandatory Human Gate**: Never auto-create issues (local `issues/NNN-*.md` or GitHub Issues via `gh`) until the human explicitly approves `Human Decision` (`Decision: approved`).
- **Bounded Revision Loop**: If `spec-reviewer` returns `REVISE`, run at most **1 revision pass** (`spec-ideator` records Pass 2 in the audit log while preserving Pass 1 history -> `spec-reviewer` appends Pass 2 in the audit log). If still unresolved, stop and escalate to the human.
- **Security**: Never read, quote, or log `.env`, credentials, API keys, tokens, or other secrets in `consider/` artifacts or messages.
- **Token & Context Discipline**: Each stage reads only the audit log file (plus main file header if needed), its role reference brief, `AGENTS.md`, and directly relevant repository paths.
- **Language**: Write `consider/` prose and headings in clear Japanese by default (or match the user's requested language), while keeping code identifiers, file paths, CLI flags, and structured metadata markers (`Status`, `Verdict: APPROVE | REVISE | REJECT`, `Decision`) in English as-is.
- **Separation of Human Spec & Audit Log**:
  - **Main file** (`consider/YYYY-MM-DD-<kebab-topic>.md`): For humans to read and decide. Never paste raw research notes, Pass 1 / Pass 2 drafts, reviewer round-trip logs, or duplicate explanations here.
  - **Audit log file** (`consider/logs/YYYY-MM-DD-<kebab-topic>-log.md`): Full verbatim record of `spec-researcher`, `spec-ideator` (Pass 1 / Pass 2), and `spec-reviewer` (Pass 1 / Pass 2).
- **One-Line Plain-Language Gloss**: For key technical constraints in the main file (IPC boundaries, security restrictions, data structures, etc.), do not list jargon alone; add a 1-line note explaining what it prevents or does ("要するに何を防ぐ／何をするものか").

## Output Files

- Main (human-facing): `consider/YYYY-MM-DD-<kebab-topic>.md` — use `consider/_TEMPLATE.md` if it exists; otherwise use [spec-template.md](./references/spec-template.md).
- Audit log (full history): `consider/logs/YYYY-MM-DD-<kebab-topic>-log.md` — use [spec-log-template.md](./references/spec-log-template.md).

## Runbook

1. **Initialize Both Artifacts**
   - Create `consider/` and `consider/logs/` if needed (use local date; set `Status: exploring` in the main file).
   - Initialize the audit log file from [spec-log-template.md](./references/spec-log-template.md).
   - Initialize the main file from `consider/_TEMPLATE.md` (if present) or [spec-template.md](./references/spec-template.md), including the relative link to `./logs/YYYY-MM-DD-<kebab-topic>-log.md`.

2. **Stage 1 — `spec-researcher` (Read-Only Research -> Audit Log)**
   - Load [researcher.md](./references/researcher.md) and pass the topic + audit log file path.
   - If your environment supports subagents, delegate this stage to a read-only/fast research agent (`research` or `flash`); otherwise execute strictly in read-only fact-finding mode.
   - Output: Populate `## 1. Research Notes (spec-researcher)` in the **audit log** with verified facts, exact file paths, constraints, and gaps only.

3. **Stage 2 — `spec-ideator` (Minimal Design Proposal -> Audit Log)**
   - Load [ideator.md](./references/ideator.md) + Section 1 of the **audit log** (`flash` or `inherit` subagent when delegating).
   - Output: Populate `## 2. Spec Proposal (spec-ideator)` in the **audit log** with a minimal proposal, explicit `Non-Goals`, trade-offs, and a rough issue split (`<= 5` files per issue).

4. **Stage 3 — `spec-reviewer` (Adversarial Review -> Audit Log)**
   - Load [reviewer.md](./references/reviewer.md) + Sections 1–2 of the **audit log** (`inherit` subagent when delegating); update main file `Status: in_review`.
   - Output: Populate `## 3. Spec Review (spec-reviewer)` in the **audit log** with verdict (`APPROVE` | `REVISE` | `REJECT`).
   - If `REVISE`: perform at most **1** revision pass (keep Pass 1 / Pass 2 full history verbatim in Sections 2–3 of the **audit log**).
   - If still not `APPROVE` (`REJECT` or unresolved after Pass 2): do **not** fill a full final spec; write only **未解決の論点（最大 3 点）** and **人間に選んでほしい方針** in the main file, link the audit log for details, and stop at Step 6 to escalate.

5. **Populate Main Human-Facing File (Post-`APPROVE`)**
   - Once `spec-reviewer` returns `APPROVE`, populate the **main file** strictly with:
     - Header: `Status` / `Date` / `Topic` / `Related Issues` / relative link to audit log (`./logs/YYYY-MM-DD-<kebab-topic>-log.md`)
     - **最終仕様（Final Specification）**: 技術選定（採用案と却下案の理由を各 1 行）、コア要件ごとの要点、割り切ったこと（`Non-Goals`）、定量目安、Issue 分割一覧表
     - **専門用語のひとこと補足**: 「要するに何を防ぐ／何をするものか」を 1 行添える
     - **レビュー後の残リスク（ある場合のみ）**: 最大 3 行程度
     - **人間の判断が必要なこと（Human Decision）**: 各項目に「選択肢」「推奨案」「判断材料 1 行」、未確認事項、`Decision` / `Rationale` / `Promoted Artifacts`
   - Do **not** include raw research notes, Pass 1 / Pass 2 drafts, reviewer dialogue, or duplicate explanations in the main file.

6. **Human Go / No-Go Gate & Chat Reply Format**
   - When reporting completion in chat, do **not** output reviewer exchanges, research logs, or design iteration history. Return **only** these 4 concise items:
     1. **最終決定の要点**（5〜10 行程度）
     2. **割り切ったこと・注意点**（3〜5 行程度）
     3. **人間が答えるべき選択・承認項目**（番号付き、推奨案つき）
     4. **生成したメインファイルと監査ログファイルのパス**
   - Update `Decision` and main file `Status` (`approved` or `rejected`) after the human responds.
   - **Only after explicit human `approved`**, invoke `.agents/skills/issue-planner/SKILL.md` (using local `issues/` files by default, or GitHub Issues via `gh` when configured/requested) and record the resulting `issues/NNN-*.md` paths or GitHub Issue `#NNN` links in `Promoted Artifacts`.
