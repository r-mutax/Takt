# Issue 017: `grep` Workspace Search Tool

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 013

## Goal
Implement a zero-dependency recursive `grep` workspace search tool (`capability: 'read'`, `requiresConfirmation: false`) with `.env`/symlink/binary isolation, deterministic sorted output, and regex/resource bounds.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-edit-and-grep-tools.md`
- `src/types.ts`
- `src/tools/workspace-path.ts`
- `src/tools/list-files.ts`

## Target Files (Create / Modify)
- `src/tools/grep.ts`
- `tests/grep.test.ts`

## Non-Goals
- Do not register `grepTool` in `src/tools/index.ts` (handled in Issue 021).
- Do not spawn `ripgrep` or add `.gitignore`/glob/context-line flags.

## Requirements
- Export `createGrepTool(options?: { now?: () => number }): Tool` and `grepTool: Tool = createGrepTool()` (`name: 'grep'`, `capability: 'read'`, `requiresConfirmation: false`).
- Strict parameter validation:
  - `pattern` (required non-empty string), `path` (optional string, default `'.'`), `isRegex` (optional strict boolean, default `false`), `ignoreCase` (optional strict boolean, default `false`).
  - `maxMatches` (optional): reject non-number / non-finite / `< 1` with `{ ok: false }`, otherwise floor and clamp upper bound to `100` (default `50`).
- Direct target vs. recursive traversal:
  - Validate direct `path` via `resolveWorkspacePath`. For a direct file target, return `{ ok: false }` if `isProtectedEnvFile`, `!stats.isFile()`, `stats.size > 512 * 1024`, or binary (NUL byte in first `8192` bytes of single `Buffer`).
  - For directory traversal: ignore `.git`, `node_modules`, `dist`; sort entries lexicographically (codepoint order); never recurse into symlinked directories; wrap per-entry `resolveWorkspacePath`, `isProtectedEnvFile`, `fs.stat` (`isFile()` + `<= 512 KB`), and `fs.readFile` (single `Buffer` 8192-byte NUL check) in `try/catch` to silently skip escaping, `.env`-targeted, broken, unreadable, non-regular, oversized, or binary files.
- Regex & resource bounds:
  - Split lines on `/\r\n|\r|\n/`; slice lines at `2000` chars before matching; cap output snippet at `200` chars (`...`).
  - When `isRegex: true`: reject length `> 256`, reject numeric backreferences (`/\\[1-9]/`), compile `new RegExp(pattern, ignoreCase ? 'i' : '')` in `try/catch` (no `'g'` flag).
  - Enforce `MAX_FILES_SCANNED = 2000` and `MAX_SCAN_MS = 5000` using injectable `now`.
- Output: `<posixRelPath>:<1-based line>: <snippet>`, `'(no matches found)'` on 0 matches, and `{ ok: true, truncated: true, output }` with an explicit footer notice whenever `maxMatches`, `MAX_FILES_SCANNED`, or `MAX_SCAN_MS` stops scanning early.
- Add thorough offline tests in `tests/grep.test.ts`.

## Acceptance Criteria
- [x] `grepTool` declares `capability: 'read'` and `requiresConfirmation: false`
- [x] Blocks direct `.env`/escape/binary/`> 512 KB` targets and silently skips them during directory traversal
- [x] Enforces `maxMatches`, `MAX_FILES_SCANNED`, `MAX_SCAN_MS` (tested with injectable `now`), regex bounds, and `truncated: true` footer
- [x] `npm run typecheck` passes
- [x] `npm test` passes
