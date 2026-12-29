# Issue 002: Tool System, Workspace Guard, and MVP Tools

- **Status**: todo
- **Model Recommendation**: flash
- **Depends On**: 001

## Goal
Implement the workspace path safety guard, the `ToolRegistry` with token-saving output truncation, and the 4 MVP tools (`list_files`, `read_file`, `write_file`, `run_command`) with comprehensive offline unit tests.

## Reference Files (Read Only What Is Needed)
- `AGENTS.md`
- `src/types.ts`
- `.agents/skills/takt-architecture/references/tool-contract.md`

## Target Files (Create / Modify)
- `src/tools/workspace-path.ts`
- `src/tools/registry.ts`
- `src/tools/list-files.ts`
- `src/tools/read-file.ts`
- `src/tools/write-file.ts`
- `src/tools/run-command.ts`
- `src/tools/index.ts`
- `tests/tools.test.ts`

## Requirements
1. **`src/tools/workspace-path.ts`**:
   - Export `resolveWorkspacePath(workspaceRoot: string, targetPath: string): string`.
   - Resolves `targetPath` relative to `workspaceRoot`.
   - Throws an Error if the resolved path escapes `workspaceRoot` (e.g., `../outside`, absolute paths outside `workspaceRoot`, prefix tricks like `C:\src\takt2`). Handle Windows case-insensitive drive letters properly.
2. **`src/tools/registry.ts`**:
   - Export `truncateOutput(text: string, maxChars: number): { text: string; truncated: boolean }`:
     - If `text.length <= maxChars`, return unchanged with `truncated: false`.
     - Otherwise keep first 60% and last 25% of `maxChars` with `\n... [truncated ${omitted} chars to save tokens] ...\n` in between.
   - Export `ToolRegistry` class:
     - `constructor(tools: Tool[], maxOutputChars?: number)`
     - `getDefinitions(): ToolDefinition[]`
     - `get(name: string): Tool | undefined`
     - `execute(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>` (catches tool errors and returns `{ ok: false, output: "Error: ..." }`; applies `truncateOutput` to result `output`).
3. **4 MVP Tools**:
   - `list_files` (`requiresConfirmation: false`): args `{ path?: string, maxDepth?: number }` (default `path: "."`, `maxDepth: 3`). Ignores `.git`, `node_modules`, `dist`, `.env` (real `.env` hidden by default? Wait: listing `.env` name is fine or omit `.env`? Actually keep ignoring `.git`, `node_modules`, `dist`; returns sorted relative paths using `/`).
   - `read_file` (`requiresConfirmation: false`): args `{ path: string, startLine?: number, endLine?: number }`. Rejects `.env` (except `.env.example` / `.env.sample`) as defense-in-depth! Supports 1-indexed inclusive `startLine`/`endLine` and prefixes line numbers (`1: ...`).
   - `write_file` (`requiresConfirmation: true`): args `{ path: string, content: string }`. Creates parent directories recursively, writes UTF-8 file inside workspace root, rejects writing `.env` outside `.env.example`? Actually allow normal workspace files, block workspace escape.
   - `run_command` (`requiresConfirmation: true`): args `{ command: string, timeoutMs?: number }` (default 30000 ms, capped at 120000 ms). Uses `child_process.execFile` or `spawn` (`powershell.exe -NoProfile -Command <cmd>` on `win32`, `sh -c <cmd>` on POSIX) with `cwd: ctx.workspaceRoot`, collects stdout/stderr/exitCode cleanly without throwing unhandled errors on non-zero exit.
4. **`src/tools/index.ts`**:
   - Export `createDefaultTools(): Tool[]` and re-export `ToolRegistry`, `truncateOutput`, `resolveWorkspacePath`.
5. **`tests/tools.test.ts`**:
   - Use temp directory (`fs.mkdtemp`) cleaned up in `afterEach`.
   - Test path traversal blocking (`../`, sibling prefix dir, absolute outside path).
   - Test `truncateOutput` below/above limit.
   - Test `list_files` ignores `node_modules`/`.git`/`dist` and respects `maxDepth`.
   - Test `read_file` line slicing and `.env` refusal (while allowing `.env.example`).
   - Test `write_file` nested directory creation and `requiresConfirmation === true`.
   - Test `run_command` simple echo command (e.g. `node -e "console.log('hi')"`) and non-zero exit handling.

## Acceptance Criteria
- [ ] All 4 tools + registry + workspace guard implemented cleanly with strict TypeScript
- [ ] Path traversal and `.env` read protection verified by tests
- [ ] Output truncation verified by tests
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
