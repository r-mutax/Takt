# Issue 016: `edit_file` Workspace Tool

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 013

## Goal
Implement a zero-dependency, exact search-and-replace `edit_file` workspace tool (`capability: 'write'`, `requiresConfirmation: true`) with strict encoding/size/BOM/EOL safety and comprehensive offline tests.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-edit-and-grep-tools.md`
- `src/types.ts`
- `src/tools/workspace-path.ts`
- `src/tools/write-file.ts`

## Target Files (Create / Modify)
- `src/tools/edit-file.ts`
- `tests/edit-file.test.ts`

## Non-Goals
- Do not register `editFileTool` in `src/tools/index.ts` or modify `src/ui/renderer.ts` (handled in Issue 021).
- Do not implement multi-hunk patches or fuzzy matching.

## Requirements
- Export `MAX_EDIT_FILE_BYTES = 1024 * 1024` and `editFileTool: Tool` (`name: 'edit_file'`, `capability: 'write'`, `requiresConfirmation: true`).
- Parameters: `path` (required non-empty string), `target` (required non-empty string), `replacement` (required string, `""` allowed), `replaceAll` (optional strict boolean, default `false`). Reject invalid types cleanly with `{ ok: false }`.
- Security & pre-read validation:
  - `resolveWorkspacePath(ctx.workspaceRoot, path)` + `isProtectedEnvFile(filePath)`.
  - `fs.stat`: reject missing file (`ENOENT`, never creates files), `!stats.isFile()`, and `stats.size > MAX_EDIT_FILE_BYTES` before reading.
  - Read single `Buffer`: reject binary files (`buf.subarray(0, 8192).includes(0)`).
  - Decode with `new TextDecoder('utf-8', { fatal: true }).decode(buf)` inside `try/catch` so non-UTF-8 files (Shift-JIS/Latin-1) fail cleanly without `\uFFFD` corruption.
  - Preserve leading UTF-8 BOM (`\uFEFF`) if present and absent from `target` (strip before matching, re-prepend on write).
- EOL classification & `$`-safe replacement:
  - 0-newline -> verbatim; pure CRLF (`\r\n` only) -> normalize `target`/`replacement` to `\r\n`; pure LF (`\n` only) -> normalize to `\n`; mixed or bare `\r` -> verbatim.
  - Reject no-op edits (`effectiveTarget === effectiveReplacement`).
  - Count non-overlapping occurrences via `indexOf` advancing by `idx + effectiveTarget.length` (`0` -> error; `>1 && !replaceAll` -> error).
  - Replace using `slice` (single) or `split(effectiveTarget).join(effectiveReplacement)` (`replaceAll`) — never `String.prototype.replace` (so `$&`, `$1`, `$$` stay literal).
- Line count summary: use consistent `countLines` (`s.length === 0 ? 0 : s.split(/\r\n|\r|\n/).length`, multiplied by `count`); return `'Edited <posixRelPath> (<count> replacement(s), -<removed>/+<added> lines)'`.
- Add thorough offline tests in `tests/edit-file.test.ts` covering CRLF/LF/mixed/0-newline/BOM preservation, `$&`/`$1` literal safety, `replaceAll`, ambiguous/missing/no-op errors, `> 1 MB`, binary, non-UTF-8, `.env`, and symlink escape rejections.

## Acceptance Criteria
- [x] `editFileTool` declares `capability: 'write'` and `requiresConfirmation: true`
- [x] Enforces `1 MB` cap, binary check, fatal UTF-8 decode, BOM/CRLF preservation, `.env`, and workspace-root containment
- [x] Literal `$`-safe replacement and non-overlapping counting verified in tests
- [x] `npm run typecheck` passes
- [x] `npm test` passes
