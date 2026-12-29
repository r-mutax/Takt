import type { Tool } from '../types.js';
import { listFilesTool } from './list-files.js';
import { readFileTool } from './read-file.js';
import { ToolRegistry, truncateOutput } from './registry.js';
import { runCommandTool } from './run-command.js';
import { resolveWorkspacePath } from './workspace-path.js';
import { writeFileTool } from './write-file.js';

export {
  ToolRegistry,
  truncateOutput,
  resolveWorkspacePath,
  listFilesTool,
  readFileTool,
  writeFileTool,
  runCommandTool,
};

/** Creates the default set of workspace MVP tools. */
export function createDefaultTools(): Tool[] {
  return [listFilesTool, readFileTool, writeFileTool, runCommandTool];
}
