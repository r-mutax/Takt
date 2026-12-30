# Issue 021: Default Tool Registration (`edit_file`, `grep`) & `edit_file` Diff Preview

- **Status**: done
- **Model Recommendation**: flash
- **Depends On**: 016, 017, 018, 019

## Goal
Export and register `editFileTool` and `grepTool` in `createDefaultTools()`, extend `src/ui/renderer.ts` with a sanitized bounded mini-diff confirmation card and `onToolCall` redaction for `edit_file`, and update tests & `README.md`.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `consider/2026-12-30-edit-and-grep-tools.md`
- `src/tools/index.ts`
- `src/tools/edit-file.ts`
- `src/tools/grep.ts`
- `src/ui/renderer.ts`
- `tests/tools.test.ts`
- `tests/ui.test.ts`
- `README.md`

## Target Files (Create / Modify)
- `src/tools/index.ts`
- `src/ui/renderer.ts`
- `tests/tools.test.ts`
- `tests/ui.test.ts`
- `README.md`

## Non-Goals
- Do not modify `ConfirmHandler`, `AgentLoop`, or `src/cli.ts`.
- Do not read target files from disk inside `src/ui/renderer.ts`.

## Requirements
- **`src/tools/index.ts`**: export `editFileTool`, `grepTool`, `createGrepTool`, and include `editFileTool` and `grepTool` in `createDefaultTools()`.
- **`src/ui/renderer.ts`**:
  - Extend `redactArgsForPreview()` so `edit_file` redacts string `target` and `replacement` to `"<N lines, M bytes>"` via `summarizeTextContent()`.
  - Extend `formatConfirmCard()` with an explicit `edit_file` branch (keeping `styles.danger(sym.bar)` for visual consistency with `write_file`/`run_command`, falling back to generic sanitized compact args if `target`/`replacement` are non-string):
    - Sanitize full `target` and `replacement` via `sanitizeTerminalText(raw, { preserveNewlines: true })` **before** splitting on `\n` (preserves indentation while neutralizing multi-line OSC/DCS/CSI/control chars).
    - Compute total line counts consistently with `edit_file` (`s.length === 0 ? 0 : s.split(/\r\n|\r|\n/).length`) and display `path:` and `diff: -<removed> / +<added> lines` up front; handle empty `replacement === ''` with `+0 lines` and no blank `+ ` row.
    - When `args.replaceAll === true`, display `warn`-styled `mode: replaceAll (ALL occurrences in file — count unknown before execution)`.
    - Render up to `MAX_DIFF_SIDE_LINES = 10` `- ` lines (`danger`) and `10` `+ ` lines (`ok`), appending `warn`-styled `... (+<K> more lines omitted)` when capped, and capping line width to `caps.columns` with `warn`-styled `... [truncated]`.
- Update `tests/tools.test.ts` (default tool registration), `tests/ui.test.ts` (`edit_file` diff card, sanitize-before-split, `replaceAll` warning, cap/truncation warnings, empty replacement, `onToolCall` redaction), and `README.md` (tool list).

## Acceptance Criteria
- [x] `createDefaultTools()` includes `edit_file` and `grep`
- [x] `formatConfirmCard` renders sanitized, bounded mini-diff for `edit_file` with `replaceAll` / omission / truncation warnings
- [x] `formatToolCall` redacts `edit_file` `target` and `replacement`
- [x] `npm run typecheck` passes
- [x] `npm test` passes
