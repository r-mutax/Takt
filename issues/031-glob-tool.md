# Issue 031: Workspace `glob` File-Pattern Search Tool

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: none

## Goal
Implement a zero-dependency, Node `>= 20`-compatible read-only `glob` tool (`capability: 'read'`, `requiresConfirmation: false`) backed by a pure zero-ReDoS POSIX glob matcher and symlink/env-safe deterministic directory traversal, and register it in `createDefaultTools()`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-glob-tool.md`
- `src/types.ts`
- `src/tools/workspace-path.ts`
- `src/tools/grep.ts`
- `src/tools/index.ts`
- `tests/tools.test.ts`

## Target Files (Create / Modify)
- `src/tools/glob-matcher.ts`
- `src/tools/glob.ts`
- `src/tools/index.ts`
- `tests/glob.test.ts`
- `tests/tools.test.ts`

## Non-Goals
- Do not add npm dependencies or Node 22+-only APIs (`fs.glob`, `path.posix.matchesGlob`).
- Do not implement `.gitignore` parsing, directory-only results, backslash-escaped metacharacters (`\*`), character classes (`[a-z]`), extglobs, negation (`!`), nested braces, or case-insensitive mode.

## Requirements
- **`src/tools/glob-matcher.ts`**:
  - Pure zero-ReDoS matcher (NO `RegExp` compilation): two-pointer per-segment wildcard matcher (`*` never crosses `/`, `?` matches one char never `/`) + two-pointer standalone `**` segment matcher (0+ segments, e.g., `**/*.ts` matches `index.ts` and `src/a/b.ts`; `a/**/b.ts` matches `a/b.ts`).
  - Pre-expansion validation: reject empty/whitespace-only patterns, `\0` bytes, and length `> 256`.
  - Flat `{a,b}` alternation: reject nested braces, unmatched `{`/`}`, empty alternatives (`{}`, `{,a}`, `{a,}`, `{a,,b}`), and no-comma single-item `{a}`. Incrementally multiply cumulative combinations (`total *= alternatives.length`) and immediately reject with an error as soon as `total > 16` (`MAX_BRACE_EXPANSIONS = 16`).
  - Post-expansion validation on **every** expanded pattern: normalize `\` -> `/`, strip leading `./` prefixes, reject empty strings, bare `.`/`./`, `././a`, `.//a`, leading `/`, trailing `/`, empty segments (`//`), Windows drive prefixes (`/^[A-Za-z]:/`), and interior `.`/`..` segments.
- **`src/tools/glob.ts`**:
  - Export `createGlobTool(options?: { now?: () => number }): Tool` and `globTool: Tool = createGlobTool()` (`name: 'glob'`, `capability: 'read'`, `requiresConfirmation: false`).
  - Parameters: `pattern` (required non-empty string), `path` (optional relative dir; `undefined`/`""` -> `'.'`, non-string -> `{ ok: false }`), `maxResults` (optional finite number `>= 1` -> `Math.floor` & clamp `<= 200`, default `100`).
  - Validate `startDir` via `resolveWorkspacePath`, `!isProtectedEnvFile`, `fs.stat().isDirectory()`, and readable `fs.readdir` (return `{ ok: false }` on failure).
  - Manual async DFS ignoring `.git`, `node_modules`, `dist`, traversing non-ignored dotfiles (`.agents/`, `.github/`, `.env.example`), checking `entry.isSymbolicLink()` **before** `entry.isDirectory()` (blocks symlinked dirs & Windows junctions), wrapping symlink `resolveWorkspacePath` + `!isProtectedEnvFile` + `fs.stat().isFile()` in `try/catch`, enforcing `!isProtectedEnvFile` and `isFile()` on regular files, and skipping unreadable child dirs/entries silently.
  - Enforce `MAX_ENTRIES_SCANNED = 5000`, `MAX_SCAN_MS = 5000` (injectable `now`), and `maxResults`; emit codepoint-sorted POSIX `/` file paths relative to `workspaceRoot`, `'(no matching files found)'` on 0 matches, and `{ ok: true, truncated: true, output }` with explicit cap footer when truncated.
- **`src/tools/index.ts` & tests**:
  - Export `createGlobTool`, `globTool`, and include `globTool` in `createDefaultTools()`.
  - Add thorough offline tests in `tests/glob.test.ts` and update default-tool / mode-policy assertions in `tests/tools.test.ts`.

## Acceptance Criteria
- [x] Pure zero-ReDoS matcher rejects Cartesian brace DoS (`> 16`), empty/no-comma braces, `\0`, traversal (`..`), and `././a` / `.//a`
- [x] Symlink-first dispatch prevents symlinked-dir/junction recursion and blocks `.env` / escaping symlink targets
- [x] `globTool` registered in `createDefaultTools()` with `capability: 'read'` and passes updated `tests/tools.test.ts`
- [x] `npm run typecheck` passes
- [ ] `npm test` passes (scoped `npx vitest run tests/glob.test.ts tests/tools.test.ts` passed; full `npm test` deferred while parallel issues run)
