import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isProtectedEnvFile,
  resolveContainedPath,
} from '../tools/workspace-path.js';

export const MAX_CONTEXT_FILE_BYTES = 64 * 1024;
const MAX_DESCRIPTION_CHARS = 120;
const SKILL_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

export type ContextSourceScope = 'global' | 'workspace';

export interface DiscoveredSkill {
  name: string;
  description: string;
  filePath: string;
  scopeRoot: string;
  source: ContextSourceScope;
}

export interface DiscoveredContext {
  homeDir?: string;
  globalAgentsMd?: string;
  workspaceAgentsMd?: string;
  skills: ReadonlyMap<string, DiscoveredSkill>;
}

export interface DiscoverAgentContextOptions {
  workspaceRoot: string;
  env?: NodeJS.ProcessEnv;
  explicitHomeDir?: string;
}

export interface ParsedSkillFrontmatter {
  name: string;
  description: string;
}

interface SafeContextFile {
  resolvedPath: string;
  realPath: string;
  content: string;
}

function safeOsHomedir(): string | undefined {
  try {
    const dir = os.homedir().trim();
    return dir.length > 0 ? dir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the user home directory for global `.agents/` discovery.
 * When `explicitHomeDir` is provided as `""`, returns `undefined` for hermetic tests.
 */
export function resolveHomeDir(
  env: NodeJS.ProcessEnv = process.env,
  explicitHomeDir?: string,
): string | undefined {
  if (explicitHomeDir !== undefined) {
    const trimmed = explicitHomeDir.trim();
    if (trimmed === '' || trimmed.includes('\0')) {
      return undefined;
    }
    return path.resolve(trimmed);
  }

  const candidate =
    env.HOME?.trim() || env.USERPROFILE?.trim() || safeOsHomedir();
  if (!candidate || candidate.includes('\0')) {
    return undefined;
  }
  return path.resolve(candidate);
}

function isValidSkillName(name: string): boolean {
  return (
    SKILL_NAME_PATTERN.test(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('..')
  );
}

function stripMatchingQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function foldBlockLines(lines: string[], folded: boolean): string {
  if (!folded) {
    return lines.join('\n');
  }
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line === '') {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
    } else {
      current.push(line.trim());
    }
  }
  if (current.length > 0) {
    paragraphs.push(current.join(' '));
  }
  return paragraphs.join('\n');
}

function collapseDescription(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_DESCRIPTION_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_DESCRIPTION_CHARS - 3).trimEnd()}...`;
}

function extractFallbackDescription(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0 && !trimmed.startsWith('#')) {
      return collapseDescription(trimmed);
    }
  }
  return '';
}

/**
 * Parses leading YAML frontmatter (`--- ... ---`) from a `SKILL.md` file,
 * supporting single-line values and YAML block scalars (`>`, `>-`, `|`, `|-`).
 * Returns `null` when the resolved skill name fails validation.
 */
export function parseSkillFrontmatter(
  content: string,
  fallbackName: string,
): ParsedSkillFrontmatter | null {
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const fmMatch = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/.exec(
    normalized,
  );

  const frontmatterRaw = fmMatch ? (fmMatch[1] ?? '') : '';
  const body = fmMatch ? normalized.slice(fmMatch[0].length) : normalized;
  const fields = new Map<string, string>();

  if (frontmatterRaw.length > 0) {
    const lines = frontmatterRaw.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const keyMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(lines[i]);
      if (!keyMatch) {
        i += 1;
        continue;
      }

      const key = keyMatch[1];
      const rawValue = keyMatch[2].trim();

      if (/^[>|][+-]?$/.test(rawValue)) {
        const isFolded = rawValue.startsWith('>');
        const collected: string[] = [];
        let baseIndent: number | undefined;
        i += 1;

        while (i < lines.length) {
          const line = lines[i];
          if (line.trim() === '') {
            collected.push('');
            i += 1;
            continue;
          }
          const indentMatch = /^([ \t]+)(.*)$/.exec(line);
          if (!indentMatch) {
            break;
          }
          const indent = indentMatch[1].length;
          if (baseIndent === undefined) {
            baseIndent = indent;
          }
          collected.push(line.slice(Math.min(indent, baseIndent)));
          i += 1;
        }

        while (collected.length > 0 && collected[collected.length - 1] === '') {
          collected.pop();
        }
        fields.set(key, foldBlockLines(collected, isFolded));
      } else {
        fields.set(key, stripMatchingQuotes(rawValue));
        i += 1;
      }
    }
  }

  const parsedName = fields.get('name');
  const name = parsedName !== undefined ? parsedName : fallbackName;
  if (!isValidSkillName(name)) {
    return null;
  }

  const rawDescription = fields.get('description') ?? '';
  const description =
    collapseDescription(rawDescription) || extractFallbackDescription(body);

  return { name, description };
}

function normalizeRealPath(realPath: string): string {
  return process.platform === 'win32' ? realPath.toLowerCase() : realPath;
}

function readSafeContextFile(
  scopeRoot: string,
  candidatePath: string,
): SafeContextFile | undefined {
  let resolvedPath: string;
  try {
    resolvedPath = resolveContainedPath(scopeRoot, candidatePath);
  } catch {
    return undefined;
  }

  if (isProtectedEnvFile(resolvedPath)) {
    return undefined;
  }

  try {
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size > MAX_CONTEXT_FILE_BYTES) {
      return undefined;
    }
    const realPath = fs.realpathSync(resolvedPath);
    const content = fs.readFileSync(resolvedPath, 'utf8');
    return { resolvedPath, realPath, content };
  } catch {
    return undefined;
  }
}

function discoverSkillsInScope(
  scopeRoot: string,
  skillsDir: string,
  source: ContextSourceScope,
  skills: Map<string, DiscoveredSkill>,
): void {
  let resolvedSkillsDir: string;
  try {
    resolvedSkillsDir = resolveContainedPath(scopeRoot, skillsDir);
    const dirStat = fs.statSync(resolvedSkillsDir);
    if (!dirStat.isDirectory()) {
      return;
    }
  } catch {
    return;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(resolvedSkillsDir, { withFileTypes: true });
  } catch {
    return;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  const canonicalScopeRoot = path.resolve(scopeRoot);

  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue;
    }
    const skillDirPath = path.join(resolvedSkillsDir, entry.name);
    try {
      const resolvedEntryDir = resolveContainedPath(scopeRoot, skillDirPath);
      if (!fs.statSync(resolvedEntryDir).isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }

    const skillFilePath = path.join(skillDirPath, 'SKILL.md');
    const file = readSafeContextFile(scopeRoot, skillFilePath);
    if (!file) {
      continue;
    }

    const parsed = parseSkillFrontmatter(file.content, entry.name);
    if (!parsed) {
      continue;
    }

    skills.set(parsed.name, {
      name: parsed.name,
      description: parsed.description,
      filePath: file.resolvedPath,
      scopeRoot: canonicalScopeRoot,
      source,
    });
  }
}

/**
 * Discovers global (`<homeDir>/.agents/`) and workspace (`AGENTS.md`,
 * `.agents/skills/<dir>/SKILL.md`) agent context with strict containment,
 * `.env` rejection, file size limits, and workspace-precedence deduplication.
 */
export function discoverAgentContext(
  options: DiscoverAgentContextOptions,
): DiscoveredContext {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const homeDir = resolveHomeDir(options.env, options.explicitHomeDir);

  const wsAgentsFile = readSafeContextFile(
    workspaceRoot,
    path.join(workspaceRoot, 'AGENTS.md'),
  );
  const workspaceAgentsMd =
    wsAgentsFile && wsAgentsFile.content.trim().length > 0
      ? wsAgentsFile.content
      : undefined;

  let globalAgentsMd: string | undefined;
  if (homeDir) {
    const globalAgentsFile = readSafeContextFile(
      homeDir,
      path.join(homeDir, '.agents', 'AGENTS.md'),
    );
    if (globalAgentsFile && globalAgentsFile.content.trim().length > 0) {
      const isDuplicate =
        wsAgentsFile !== undefined &&
        normalizeRealPath(globalAgentsFile.realPath) ===
          normalizeRealPath(wsAgentsFile.realPath);
      if (!isDuplicate) {
        globalAgentsMd = globalAgentsFile.content;
      }
    }
  }

  const rawSkills = new Map<string, DiscoveredSkill>();
  if (homeDir) {
    discoverSkillsInScope(
      homeDir,
      path.join(homeDir, '.agents', 'skills'),
      'global',
      rawSkills,
    );
  }
  discoverSkillsInScope(
    workspaceRoot,
    path.join(workspaceRoot, '.agents', 'skills'),
    'workspace',
    rawSkills,
  );

  const sortedSkills = new Map<string, DiscoveredSkill>(
    [...rawSkills.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );

  return {
    homeDir,
    globalAgentsMd,
    workspaceAgentsMd,
    skills: sortedSkills,
  };
}
