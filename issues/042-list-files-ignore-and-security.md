# Issue 042: Integrate `workspace-ignore` & Symlink Security into `list_files`

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 041

## Goal
Replace `list_files`'s local `IGNORED_NAMES` with `workspace-ignore.ts` and unify `.env`/`.git`/symlink security boundaries across lexical and realpath-resolved paths.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-workspace-ignore.md`
- `src/tools/workspace-ignore.ts`
- `src/tools/list-files.ts`
- `tests/tools.test.ts`

## Target Files (Create / Modify)
- `src/tools/list-files.ts`
- `tests/tools.test.ts`

## Non-Goals
- Do not add `includeIgnored` parameters or alter `read_file`/`write_file`/`edit_file`.
- Do not modify `grep.ts` or `glob.ts` (handled in Issue 043).

## Requirements
- Load the shared workspace ignore matcher via `workspace-ignore.ts` in `src/tools/list-files.ts` and remove the duplicated local `IGNORED_NAMES`.
- Enforce Layer 0 security check on BOTH lexical and `realpath`-resolved relative segments for the explicit start `path`: return `{ ok: false }` if the start path targets `.env` or `.git` (including via symlink such as `git-link -> .git` or `secret -> .env`).
- Allow explicit non-security ignored start paths (e.g., `path: 'dist'`) to be listed while still applying `isEntryIgnored` to child entries.
- Check `entry.isSymbolicLink()` before `entry.isDirectory()` during traversal: never recurse into symlink directories or Windows junctions, validate file symlink targets against workspace containment and Layer 0 (lexical + realpath), and skip broken symlinks (`ENOENT`) safely without aborting traversal. Preserve `.env.example` / `.env.sample`.
- Add offline unit tests in `tests/tools.test.ts` covering `.gitignore`/`.taktignore` filtering, `!dist` negation override, `.env`/`.git` start-path refusal (direct & symlink), symlink directory non-recursion, broken symlink skipping, and `.env.example` visibility.

## Acceptance Criteria
- [x] `list_files` uses `workspace-ignore.ts` and removes local `IGNORED_NAMES`
- [x] Direct and symlinked `.env`/`.git` start paths fail closed (`ok: false`), symlink dirs are not traversed, and broken symlinks do not abort listing
- [x] `npm run typecheck` passes
- [x] `npm test` passes
