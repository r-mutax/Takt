# Tool & LLM Contract Reference

## ConversationMessage Representation
Messages stored in `AgentLoop` history use a provider-agnostic structure that maps 1:1 to Gemini `Content`:

- `{ role: 'user', parts: [{ type: 'text', text: string }] }`
- `{ role: 'model', parts: Array<{ type: 'text', text: string } | { type: 'function_call', name: string, args: Record<string, unknown> }> }`
- `{ role: 'user', parts: Array<{ type: 'function_response', name: string, response: Record<string, unknown> }> }`

> Note: Gemini expects `functionResponse` parts inside a `role: 'user'` turn immediately following the `role: 'model'` turn that emitted `functionCall`.

## MVP Tool Specifications

| Tool | `requiresConfirmation` | Parameters | Behavior |
| :--- | :---: | :--- | :--- |
| `list_files` | `false` | `path?: string`, `maxDepth?: number` | Lists files relative to workspace root; ignores `.git`, `node_modules`, `dist`. |
| `read_file` | `false` | `path: string`, `startLine?: number`, `endLine?: number` | Reads UTF-8 file inside workspace root; supports 1-indexed line slicing. |
| `write_file` | `true` | `path: string`, `content: string` | Creates parent dirs if needed and writes UTF-8 file inside workspace root. |
| `run_command` | `true` | `command: string`, `timeoutMs?: number` | Executes shell command in workspace root (`powershell.exe` on Windows, `sh` on POSIX); returns stdout, stderr, exitCode. |

## Tool Result Truncation Format
When serialized tool output exceeds `maxOutputChars`:
- Preserve first 60% and last 25% of characters.
- Insert `\n... [truncated N chars to save tokens] ...\n` between them.
