# Issue 041: Shared Zero-ReDoS `workspace-ignore` Core Module

- **Status**: done
- **Model Recommendation**: inherit
- **Depends On**: none

## Goal
Implement the shared internal `src/tools/workspace-ignore.ts` module supporting root `.gitignore` and `.taktignore` with Zero-ReDoS matching, 4-layer security-first evaluation, and TOCTOU-safe bounded file loading.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-workspace-ignore.md`
- `src/tools/workspace-path.ts`
- `src/tools/glob-matcher.ts`

## Target Files (Create / Modify)
- `src/tools/workspace-path.ts`
- `src/tools/glob-matcher.ts`
- `src/tools/workspace-ignore.ts`
- `tests/workspace-ignore.test.ts`

## Non-Goals
- Do not re-export `workspace-ignore.ts` from `src/tools/index.ts`.
- Do not support nested `.gitignore`/`.taktignore`, `.git/info/exclude`, global gitignore, `git check-ignore`, character classes `[a-z]`, extglob, backslash escaping, or caching/watchers.
- Do not wire `list_files`, `grep`, or `glob` in this issue (handled in Issues 042–043).

## Requirements
- Export `isProtectedEnvBasename(basename: string): boolean` from `src/tools/workspace-path.ts` (keeping `.env.example` / `.env.sample` allowed) and reuse shared segment/path two-pointer Zero-ReDoS matching helpers from `src/tools/glob-matcher.ts` (zero `RegExp`).
- Implement `src/tools/workspace-ignore.ts`:
  - **4-layer evaluation**:
    - Layer 0 (immutable floor, cannot be negated with `!`): returns `true` if ANY segment of the relative POSIX path is `.git` (case-insensitive) or matches `isProtectedEnvBasename(seg)`.
    - Layer 1 (default baseline, overridable with `!`): `node_modules` and `dist` (`dirOnly: false`).
    - Layer 2: root `.gitignore` / Layer 3: root `.taktignore` (last-matching-rule wins across Layers 1–3).
  - **Syntax**: `#` comments, trailing space/tab trimming, leading `!` negation, trailing `/` (`dirOnly: true`), leading/internal `/` root-anchored, bare patterns matching a single segment, `*`/`?`/`**` via iterative two-pointer matching. Trailing `/**` (e.g., `dist/**`) matches descendants only and NOT the parent directory (`dist`). Treat `\` literally even on Windows.
  - **Security & TOCTOU-safe loading**: validate ignore files with `resolveContainedPath` + Layer 0 on BOTH lexical and `realpath`-resolved relative segments, then open via `fs.open(..., 'r')` -> `handle.stat().isFile()` -> fixed-length `MAX_IGNORE_FILE_BYTES + 1` (`64 KiB + 1`) read. If truncated, slice at last `0x0a` byte (`-1` -> empty slice) before UTF-8 decode, strip leading BOM, split `/\r?\n/`. Enforce `MAX_IGNORE_RULES = 500` (prioritizing `.taktignore`) and `MAX_PATTERN_LENGTH = 256` (skipping `\0`/oversized lines).
  - Expose `isSecurityBlocked(relPosix)`, `isEntryIgnored(relPosix, isDir)`, `isIgnored(relPosix, isDir)` (checking ancestors top-down and short-circuiting on first `true`), plus a helper to check lexical + `realpath` Layer 0 containment for explicit start paths and symlink targets. Keep `truncated` as internal/test metadata only (never exposed in tool output).
- Add thorough offline unit tests in `tests/workspace-ignore.test.ts` covering all 4 layers, Layer 0 non-negatability (`!.env`, `!.git`), `!dist` / `!dist/` overrides, trailing `/**` non-parent match, Windows literal `\`, `64 KiB` truncation (including no-newline case), `500` rule / `256` char caps, symlinked `.gitignore` escape rejection, and broken symlink handling.

## Acceptance Criteria
- [x] `src/tools/workspace-ignore.ts` implements all 4 layers with Zero-ReDoS two-pointer matching and zero external dependencies
- [x] TOCTOU-safe `fs.open` + `64 KiB` boundary + lexical/realpath Layer 0 checks pass all tests
- [x] `npm run typecheck` passes
- [x] `npm test` passes
