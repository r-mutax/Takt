import type { Tool } from '../types.js';
import { editFileTool } from './edit-file.js';
import { createGlobTool, globTool } from './glob.js';
import { createGrepTool, grepTool } from './grep.js';
import { listFilesTool } from './list-files.js';
import { createLoadSkillTool } from './load-skill.js';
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
  editFileTool,
  runCommandTool,
  grepTool,
  createGrepTool,
  globTool,
  createGlobTool,
  createLoadSkillTool,
};

/** Creates the default set of workspace MVP tools. */
export function createDefaultTools(): Tool[] {
  return [
    listFilesTool,
    readFileTool,
    writeFileTool,
    editFileTool,
    runCommandTool,
    grepTool,
    globTool,
  ];
}
