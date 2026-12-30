import fs from 'node:fs';
import {
  type DiscoveredSkill,
  MAX_CONTEXT_FILE_BYTES,
} from '../context/discovery.js';
import type { Tool, ToolContext, ToolResult } from '../types.js';
import { isProtectedEnvFile, resolveContainedPath } from './workspace-path.js';

const SKILL_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const CLOSING_SKILL_TAG_RE = /<\/skill>/gi;

function isValidSkillName(name: string): boolean {
  return (
    SKILL_NAME_PATTERN.test(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('..')
  );
}

/**
 * Creates a read-only `load_skill` tool bound to the discovered skills map.
 * Enforces skill-map membership, name validation, containment within `scopeRoot`,
 * `.env` exclusion, and `stat.size <= MAX_CONTEXT_FILE_BYTES` before reading.
 */
export function createLoadSkillTool(
  skills: ReadonlyMap<string, DiscoveredSkill>,
): Tool {
  return {
    definition: {
      name: 'load_skill',
      description:
        'Load full instructions for a discovered skill by exact name.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Exact name of the skill to load.',
          },
        },
        required: ['name'],
      },
    },
    capability: 'read',
    requiresConfirmation: false,

    async execute(
      args: Record<string, unknown>,
      _ctx: ToolContext,
    ): Promise<ToolResult> {
      if (typeof args.name !== 'string' || args.name.trim().length === 0) {
        return {
          ok: false,
          output: 'Error: "name" must be a non-empty string.',
        };
      }

      const name = args.name.trim();
      if (!isValidSkillName(name)) {
        return {
          ok: false,
          output: `Error: Invalid skill name "${name}".`,
        };
      }

      const skill = skills.get(name);
      if (!skill) {
        return {
          ok: false,
          output: `Error: Unknown skill "${name}".`,
        };
      }

      let resolvedPath: string;
      try {
        resolvedPath = resolveContainedPath(skill.scopeRoot, skill.filePath);
      } catch {
        return {
          ok: false,
          output: `Error: Skill "${name}" path escapes its containment root.`,
        };
      }

      if (isProtectedEnvFile(resolvedPath)) {
        return {
          ok: false,
          output: 'Error: Reading .env files is blocked for security reasons.',
        };
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(resolvedPath);
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          output: `Error: Unable to access skill "${name}": ${message}`,
        };
      }

      if (!stat.isFile()) {
        return {
          ok: false,
          output: `Error: Skill "${name}" is not a regular file.`,
        };
      }

      if (stat.size > MAX_CONTEXT_FILE_BYTES) {
        return {
          ok: false,
          output: `Error: Skill "${name}" exceeds maximum size of ${MAX_CONTEXT_FILE_BYTES} bytes.`,
        };
      }

      let content: string;
      try {
        content = fs.readFileSync(resolvedPath, 'utf8');
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          output: `Error: Unable to read skill "${name}": ${message}`,
        };
      }
      const safeContent = content.replace(CLOSING_SKILL_TAG_RE, '<\\/skill>');

      return {
        ok: true,
        output: `<skill name="${skill.name}">\n${safeContent}\n</skill>`,
      };
    },
  };
}
