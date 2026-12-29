# Takt — Agent Guidelines

Takt is a minimal, token-efficient CLI coding agent powered by the Gemini API (`@google/genai`), built with TypeScript (Node.js v24, ESM).

## Architecture Map
- `src/types.ts` — Shared contracts (`LlmClient`, `Tool`, `TokenUsage`, `ConversationMessage`).
- `src/config.ts` — Env/CLI config loader (`.env`, `GEMINI_API_KEY`, `TAKT_MODEL`).
- `src/tools/` — Workspace-bounded tools (`registry.ts`, `workspace-path.ts`, `read-file.ts`, `write-file.ts`, `list-files.ts`, `run-command.ts`).
- `src/llm/gemini-client.ts` — `@google/genai` adapter implementing `LlmClient`.
- `src/core/` — `agent-loop.ts` (ReAct loop & safety limits) and `token-tracker.ts`.
- `src/cli.ts` — Entry point (`takt` REPL & `-p` one-shot mode).
- `tests/` — Vitest unit tests (mocked LLM; zero real API calls).
- `issues/` — Local Markdown issue tracker.
- `consider/` — Spec exploration, proposals, and review notes before issue creation.
- `logs/` — Daily session handoff logs (`YYYY-MM-DD.md`).

## Commands
- Typecheck: `npm run typecheck`
- Test: `npm test`
- Build: `npm run build`

## Engineering Rules
1. Strict TypeScript (`"strict": true`), ESM with `.js` import extensions in relative imports (`import { x } from './foo.js'`).
2. Never use `any`; prefer explicit types or `unknown` with narrowing.
3. Keep modules small, pure, and testable via dependency injection (`LlmClient`, `Tool`, `ConfirmHandler`).
4. **Zero API cost in tests**: Unit tests must mock `LlmClient` / SDK calls and never hit the network.
5. **Security**: Never read or log `.env` or API keys. All filesystem tools must enforce workspace root boundaries.
6. **Token efficiency**: Read only files listed in your assigned Issue or directly referenced. Keep reports concise.
7. **Human review gate**: Keep upstream Go/No-Go (`consider/`, `issues/`) and downstream sign-off with the human — after `code-reviewer` passes, pause before `git commit`/`git push` and present a concise change summary, `git diff --stat`, and how to try/verify the change (unless the user explicitly asks to commit/push directly).

## Skills (Load On Demand)
- Planning / breaking down issues -> `.agents/skills/issue-planner/SKILL.md`
- Exploring & reviewing specs -> `.agents/skills/spec-pipeline/SKILL.md`
- Implementing an issue -> `.agents/skills/issue-worker/SKILL.md`
- Reviewing changes -> `.agents/skills/code-reviewer/SKILL.md`
- Core architecture / tool contract details -> `.agents/skills/takt-architecture/SKILL.md`
- Session wrap-up / handoff note -> `.agents/skills/session-handoff/SKILL.md`
