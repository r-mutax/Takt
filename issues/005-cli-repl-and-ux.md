# Issue 005: CLI Entry Point, Interactive REPL, and `takt` Command UX

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 004

## Goal
Build the `takt` CLI entry point (`src/cli.ts`) supporting `--help`, one-shot mode (`takt -p "..."`), and interactive REPL mode (`/help`, `/usage`, `/clear`, `/exit`), with clear tool logs, `[y/N]` confirmation prompts, and per-turn token usage reporting.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `src/types.ts`
- `src/config.ts`
- `src/core/agent-loop.ts`
- `src/core/token-tracker.ts`
- `src/llm/gemini-client.ts`
- `src/tools/index.ts`

## Target Files (Create / Modify)
- `src/cli.ts`
- `tests/cli.test.ts`

## Requirements
1. **`src/cli.ts`**:
   - Starts with `#!/usr/bin/env node` so `npm link` / `bin.takt` works directly.
   - Export `formatHelpText(): string` documenting usage, flags (`-p/--prompt`, `-m/--model`, `--max-steps`, `--token-budget`, `--max-output-chars`, `-y/--yes`, `-h/--help`), env vars (`GEMINI_API_KEY`, `TAKT_MODEL`), and REPL commands (`/help`, `/usage`, `/clear`, `/exit`).
   - Export `handleSlashCommand(input: string, deps: { loop: AgentLoop; tracker: TokenTracker; write: (s: string) => void }): 'handled' | 'exit' | 'not_command'`:
     - `/help`: prints REPL command help
     - `/usage`: prints detailed token usage and remaining budget
     - `/clear`: clears `AgentLoop` conversation history (retains cumulative session token count)
     - `/exit` or `/quit`: returns `'exit'`
   - Export `runCli(argv: string[], io?: CliIo)` for testability (allowing injected stdout/stderr/confirm/llm factory in unit tests):
     - If `--help`: prints help text and returns exit code `0` (does NOT require `GEMINI_API_KEY`).
     - Validates `GEMINI_API_KEY` via `assertApiKey(config)`; if missing, prints clear Japanese/English hint pointing to `.env.example` and returns exit code `1`.
     - Tool progress output: prints concise `[tool] <name>(<compact args>)` and truncated status so user can observe agent behavior.
     - Confirmation prompt: when `autoApprove` is false, asks `[confirm] Run <toolName> with <args>? [y/N]: ` via readline; only `y` / `yes` approves.
     - One-shot mode (`config.prompt` set): runs a single `loop.runTurn(config.prompt)`, prints answer and `[tokens: ...]` footer, returns exit code `0`.
     - REPL mode: greets with `Takt CLI (model: <model>, budget: <budget> tokens). Type /help or /exit.`, loops reading user lines until `/exit` or EOF.
   - Only execute `runCli(process.argv.slice(2))` automatically when `cli.ts` is the main module (so importing `cli.ts` in Vitest does not start the REPL!).
2. **`tests/cli.test.ts`**:
   - Test `formatHelpText()` contains key flags and commands.
   - Test `runCli(['--help'])` returns `0` without needing `GEMINI_API_KEY`.
   - Test `runCli(['-p', 'hello'])` without `GEMINI_API_KEY` returns `1` with helpful message.
   - Test `runCli(['-p', 'hello'])` with injected mock `LlmClient` runs end-to-end and prints answer + token summary.
   - Test `handleSlashCommand` for `/help`, `/usage`, `/clear`, `/exit`, and normal text.

## Acceptance Criteria
- [x] `src/cli.ts` supports `--help`, `-p` one-shot, and interactive REPL
- [x] `npm run build` produces `dist/cli.js` with `#!/usr/bin/env node`
- [x] `node dist/cli.js --help` exits 0 and displays usage
- [x] `npm run typecheck` passes
- [x] `npm test` passes
