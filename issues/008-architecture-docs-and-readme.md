# Issue 008: Architecture Documentation (`docs/architecture.md`, ADR Template) and `README.md`

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Create the canonical human-and-agent software design foundation (`docs/architecture.md` and `docs/adr/_TEMPLATE.md`) and a clear, practical `README.md` for Takt.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `package.json`
- `.env.example`
- `.agents/skills/takt-architecture/SKILL.md`
- `.agents/skills/takt-architecture/references/tool-contract.md`
- `src/cli.ts`
- `src/core/agent-loop.ts`
- `src/tools/workspace-path.ts`

## Target Files (Create / Modify)
- `docs/architecture.md`
- `docs/adr/_TEMPLATE.md`
- `README.md`

## Non-Goals
- Do NOT modify any TypeScript source files under `src/` or tests under `tests/`.
- Do NOT duplicate full code listings in docs; keep documentation concise, accurate, and aligned with the current MVP codebase.
- Do NOT edit `.agents/hooks.json` or `AGENTS.md` (to keep this issue parallel-safe with Issues 006 and 007).

## Requirements
1. **`docs/architecture.md`**:
   - Document Takt's current MVP architecture cleanly:
     - **Design Principles**: minimal codebase, strict TypeScript + DI, zero-cost offline testing, built-in token economy, workspace-bounded security.
     - **Module Layering & Dependency Flow**: ASCII or Mermaid diagram (`cli.ts` -> `core/agent-loop.ts` -> `llm/gemini-client.ts`, `tools/*`, `core/token-tracker.ts` -> `types.ts`) and brief responsibility table per module.
     - **Agent Loop & Token Economy**: ReAct step flow, `maxSteps`, `tokenBudget`, `truncateOutput` (60%/25%), history rollback/integrity guarantees, and concise system prompt policy.
     - **Security Boundaries**: workspace root containment (including symlink/realpath guard), `.env` read/write blocking, `requiresConfirmation` gating (`write_file`, `run_command`), and `GEMINI_API_KEY` stripping/redaction.
     - **Extensibility Notes**: how DI boundaries (`LlmClient`, `ConfirmHandler`, `AgentLoopCallbacks`, `Tool`) support future frontends (e.g., VS Code extension) and additional tools.
2. **`docs/adr/_TEMPLATE.md`**:
   - Lightweight Architecture Decision Record template (`# ADR NNNN: <Title>`, Status, Date, Context, Decision, Consequences, Alternatives Considered).
3. **`README.md`**:
   - Clear project introduction (Japanese or concise Japanese/English matching the repo style — use clear Japanese with standard CLI/technical terms).
   - Sections:
     - Overview & key features (Gemini API, workspace guard, confirmation prompts, token budget & truncation)
     - Prerequisites (Node.js v24+, Google AI Studio `GEMINI_API_KEY`)
     - Setup & Installation (`npm install`, `npm run build`, `.env.example` -> `.env`, optional `npm link` to run `takt` globally)
     - Usage examples: `takt --help`, one-shot (`-p`), interactive REPL (`/help`, `/usage`, `/clear`, `/exit`), key CLI options table
     - Development commands (`npm run typecheck`, `npm test`, `npm run build`, `npm run dev`)
     - Links to `docs/architecture.md`, `docs/roadmap.md`, and `AGENTS.md`.

## Acceptance Criteria
- [x] `docs/architecture.md` accurately reflects the current MVP architecture, security boundaries, and DI extension points
- [x] `docs/adr/_TEMPLATE.md` provides a clean ADR template for future design decisions
- [x] `README.md` accurately documents setup, CLI flags, REPL commands, and dev scripts matching `src/cli.ts` and `package.json`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
