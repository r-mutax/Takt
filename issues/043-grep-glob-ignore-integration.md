# Issue 043: Integrate `workspace-ignore` & Symlink-First Checks into `grep` and `glob`

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 041

## Goal
Replace duplicated ignore lists in `grep` and `glob` with `workspace-ignore.ts` and unify symlink-first and Layer 0 lexical/realpath security checks across both tools.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-workspace-ignore.md`
- `src/tools/workspace-ignore.ts`
- `src/tools/grep.ts`
- `src/tools/glob.ts`
- `tests/grep.test.ts`
- `tests/glob.test.ts`

## Target Files (Create / Modify)
- `src/tools/grep.ts`
- `src/tools/glob.ts`
- `tests/grep.test.ts`
- `tests/glob.test.ts`

## Non-Goals
- Do not add `includeIgnored` parameters or expose ignore `truncated` metadata in `ToolResult.output`.
- Do not modify `list-files.ts` or `workspace-ignore.ts`.

## Requirements
- Update `src/tools/grep.ts` and `src/tools/glob.ts` to use `workspace-ignore.ts` instead of duplicated `IGNORED_NAMES` / `IGNORED_DIRS`.
- Enforce Layer 0 lexical + `realpath` relative-segment checks on explicit `path` arguments and symlinked entries (blocking `git-link -> .git` and `secret.txt -> .env/creds.txt`, while allowing explicit non-security ignored paths such as `path: 'dist'` or a single file `dist/out.js` and keeping `.env.example` accessible).
- Unify `grep.ts` traversal to check `entry.isSymbolicLink()` BEFORE `entry.isDirectory()` (preventing symlink directory / junction recursion) and safely skip broken symlinks (`ENOENT`) in both `grep` and `glob`.
- Add offline tests in `tests/grep.test.ts` and `tests/glob.test.ts` covering `.gitignore`/`.taktignore` filtering, `!dist` overrides, explicit `path: 'dist'` access, symlinked `.git`/`.env` blocking, symlink dir non-recursion in `grep`, and broken symlink skipping.

## Acceptance Criteria
- [x] `grep` and `glob` share `workspace-ignore.ts` with zero duplicated ignore sets
- [x] Symlink-first dispatch and Layer 0 lexical/realpath checks pass for both tools
- [x] `npm run typecheck` passes
- [x] `npm test` passes
