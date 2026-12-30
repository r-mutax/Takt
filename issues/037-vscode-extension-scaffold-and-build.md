# Issue 037: VS Code Extension Scaffold, Manifest, `esbuild` & Vitest Plumbing

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Create the isolated `extensions/vscode/` scaffold with its VS Code manifest (`engines.vscode: "^1.93.0"`), strict TypeScript config, `esbuild` CJS/Webview bundler, `.vscodeignore`, and offline Vitest test runner without disturbing root CLI packaging.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-vscode-extension.md`
- `package.json`
- `tsconfig.json`
- `vitest.config.ts`

## Target Files (Create / Modify)
- `extensions/vscode/package.json`
- `extensions/vscode/tsconfig.json`
- `extensions/vscode/esbuild.mjs`
- `extensions/vscode/vitest.config.ts`
- `extensions/vscode/.vscodeignore`

## Non-Goals
- Do not modify root `package.json`, root `tsconfig.json`, or root `vitest.config.ts`.
- Do not add React/Vue/Svelte or runtime webview frameworks.
- Do not store any API key setting in `contributes.configuration`.

## Requirements
- **`extensions/vscode/package.json`**:
  - `"engines": { "vscode": "^1.93.0" }`, `"main": "./dist/extension.js"`.
  - `contributes.viewsContainers.activitybar` + `contributes.views` declaring `takt.chatView` (`"type": "webview"`).
  - `contributes.commands`: `takt.setApiKey` (`Takt: Set Gemini API Key`), `takt.clearApiKey` (`Takt: Clear Gemini API Key`), `takt.focusChat` (`Takt: Focus Chat`).
  - `contributes.configuration`: `takt.model` (default `'gemini-flash-latest'`), `takt.mode` (`'default' | 'no-exec' | 'readonly'`, default `'default'`), `takt.preset` (default `'default'`), `takt.tokenBudget` (default `50000`), `takt.maxSteps` (default `10`), `takt.maxOutputChars` (default `8000`), `takt.noContext` (default `false`), `takt.enableWebSearch` (default `false`), `takt.enableWebFetch` (default `false`) — **strictly NO API key setting**.
  - DevDependencies: `@types/vscode`, `@types/node`, `esbuild`, `typescript`, `vitest`. Scripts: `typecheck`, `build`, `test`.
- **`extensions/vscode/tsconfig.json`**: strict TypeScript (`"strict": true`, no `any`), clean paths covering `src/` and `tests/`.
- **`extensions/vscode/esbuild.mjs`**: builds:
  - Extension Host bundle: `src/extension.ts` -> `dist/extension.js` (`format: 'cjs'`, `platform: 'node'`, `target: 'node20'`, `bundle: true`, `external: ['vscode']`).
  - Webview browser bundle: `src/webview/main.ts` -> `dist/webview.js` (`format: 'iife'`, `platform: 'browser'`, `target: 'es2022'`, `bundle: true`).
- **`extensions/vscode/vitest.config.ts`**: `environment: 'node'`, `include: ['tests/**/*.test.ts']`.
- **`extensions/vscode/.vscodeignore`**: excludes `src/`, `tests/`, `tsconfig.json`, `vitest.config.ts`, `esbuild.mjs`, `*.map`, `.env*`.

## Acceptance Criteria
- [ ] `extensions/vscode/package.json` declares `engines.vscode: "^1.93.0"`, Activity Bar `takt.chatView`, SecretStorage commands, and zero API key settings
- [ ] Root `package.json`, `tsconfig.json`, and `vitest.config.ts` remain untouched
- [ ] `extensions/vscode/esbuild.mjs` targets CJS `node20` (`--external:vscode`) and browser IIFE `dist/webview.js`
- [ ] `npm run typecheck` passes (root repo)
- [ ] `npm test` passes (root repo)
