# ADR 0001: VS Code Extension Core/UI Split

- **Status**: Accepted
- **Date**: 2026-12-30

## Context
Takt's core agent orchestration (`AgentLoop`, `ToolRegistry`, `TokenTracker`, `GeminiLlmClient`, workspace tools, and context/preset helpers) already isolates terminal I/O behind dependency injection (`LlmClient`, `ConfirmHandler`, `AgentLoopCallbacks`), while CLI concerns live in `src/config.ts`, `src/cli.ts`, and `src/ui/*` (using `node:readline` and `process.stdin`/`process.stdout`).

To embed Takt in a VS Code extension (`extensions/vscode/`), we need:
1. A stable, terminal-free public Core import boundary that excludes `src/config.ts`, `src/cli.ts`, `src/ui/*`, and `node:readline`.
2. A CommonJS bundle compatible with the VS Code Extension Host (`--target=node20`, `--external:vscode`) without breaking the root CLI package (`"type": "module"`, NodeNext ESM, `tsconfig.json`, `vitest.config.ts`).

## Decision
Adopt **Option A: Additive Public Core Barrel (`src/core-api.ts`) + Bundled `extensions/vscode/`**:
- Expose all terminal-free core classes, tool factories, context/preset helpers, and shared contracts from a single barrel module: `src/core-api.ts`.
- Explicitly forbid `src/core-api.ts` (and its transitive module graph) from importing `src/config.ts`, `src/cli.ts`, `src/ui/*`, or `node:readline`, enforced by an offline Vitest guard in `tests/core-api.test.ts`.
- Place the VS Code adapter and webview UI under `extensions/vscode/` and bundle the Extension Host entrypoint with `esbuild` (`--format=cjs --platform=node --target=node20 --external:vscode`), keeping the root CLI package layout, `package.json`, and `tsconfig.json` unchanged.

## Consequences
- **Positive**:
  - Zero disruption to the root CLI build, tests, or `takt` binary packaging.
  - Clean Core/UI boundary with compile-time and test-enforced separation from terminal/CLI code.
  - Enables offline unit testing of both `src/core-api.ts` and the VS Code session controller without launching Electron.
- **Negative / Trade-offs**:
  - `extensions/vscode/` relies on `esbuild` bundling across the repository root (`../../src/core-api.ts`) rather than consuming a separately published npm package.
  - Because `AgentLoop` does not currently accept an `AbortSignal`, UI cancellation must detach or wait for in-flight requests at the extension controller layer.

## Alternatives Considered
- **Option B — npm Workspaces Monorepo (`packages/core`, `packages/cli`, `packages/vscode`)**: Rejected as premature structural churn for a minimal codebase; can still be adopted later on top of the `src/core-api.ts` boundary if multiple external packages need independent publishing.
- **Option C — Spawning the `takt` CLI as a Subprocess**: Rejected because terminal parsing/IPC over stdio is fragile, complicates `SecretStorage` API key injection and inline confirmation cards, and adds process-management overhead.
