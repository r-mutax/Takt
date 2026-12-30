import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  AgentLoop,
  COMPACTION_SYSTEM_INSTRUCTION,
  DEFAULT_SYSTEM_INSTRUCTION,
  GeminiLlmClient,
  GeminiWebSearchClient,
  TokenTracker,
  ToolRegistry,
  composeSystemInstruction,
  createDefaultTools,
  createLoadSkillTool,
  createNodeWebFetchTransport,
  createWebFetchTool,
  createWebSearchTool,
  discoverAgentContext,
  isProtectedEnvFile,
  listPresets,
  resolveContainedPath,
  resolveHomeDir,
  resolvePreset,
  resolveWorkspacePath,
  truncateOutput,
  type AgentLoopCallbacks,
  type AgentLoopOptions,
  type AgentTurnResult,
  type CompactResult,
  type DiscoveredContext,
  type DiscoveredSkill,
  type ExecutionMode,
  type LlmClient,
  type LlmGenerateParams,
  type PresetInfo,
  type Tool,
  type WebFetchTransport,
  type WebSearchClient,
} from '../src/core-api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');

const IMPORT_SPECIFIER_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function extractImportSpecifiers(sourceText: string): string[] {
  const specifiers: string[] = [];
  for (const match of sourceText.matchAll(IMPORT_SPECIFIER_RE)) {
    const specifier = match[1] ?? match[2];
    if (specifier) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

function resolveLocalTsImport(
  fromFile: string,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith('.')) {
    return undefined;
  }
  const baseDir = path.dirname(fromFile);
  const rawTarget = path.resolve(baseDir, specifier);
  const candidates = [
    rawTarget.replace(/\.js$/i, '.ts'),
    rawTarget.replace(/\.js$/i, '.tsx'),
    rawTarget,
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return undefined;
}

function toPosixRelative(filePath: string): string {
  return path.relative(REPO_ROOT, filePath).split(path.sep).join('/');
}

describe('src/core-api.ts barrel', () => {
  it('constructs and executes a mocked AgentLoop solely via src/core-api.ts imports', async () => {
    const mockTool: Tool = {
      definition: {
        name: 'echo_note',
        description: 'Returns a mocked note.',
        parameters: {
          type: 'object',
          properties: {
            note: { type: 'string', description: 'Note text' },
          },
          required: ['note'],
        },
      },
      capability: 'read',
      requiresConfirmation: false,
      async execute(args) {
        return {
          ok: true,
          output: `echo:${String(args.note ?? '')}`,
        };
      },
    };

    const mode: ExecutionMode = 'readonly';
    const registry = new ToolRegistry([mockTool], 4000, mode);
    const tracker = new TokenTracker(10000);

    const llmCalls: LlmGenerateParams[] = [];
    const llm: LlmClient = {
      async generate(params) {
        llmCalls.push(params);
        if (llmCalls.length === 1) {
          return {
            functionCalls: [
              {
                type: 'function_call',
                name: 'echo_note',
                args: { note: 'hello-core' },
              },
            ],
            usage: { promptTokens: 20, candidatesTokens: 10, totalTokens: 30 },
          };
        }
        return {
          text: 'Core loop finished offline.',
          functionCalls: [],
          usage: { promptTokens: 25, candidatesTokens: 15, totalTokens: 40 },
        };
      },
    };

    const events: string[] = [];
    const callbacks: AgentLoopCallbacks = {
      onLlmStart: (step) => events.push(`llm_start:${step}`),
      onLlmEnd: (step) => events.push(`llm_end:${step}`),
      onToolCall: (name) => events.push(`tool_call:${name}`),
      onToolResult: (name, res) =>
        events.push(`tool_result:${name}:${String(res.ok)}`),
    };

    const confirm = vi.fn(async () => true);
    const presetInfo: PresetInfo | undefined = listPresets('').find(
      (p) => p.name === 'default',
    );
    expect(presetInfo?.source).toBe('builtin');

    const emptySkills: ReadonlyMap<string, DiscoveredSkill> = new Map();
    const emptyContext: DiscoveredContext = { skills: emptySkills };
    const systemInstruction = composeSystemInstruction(
      DEFAULT_SYSTEM_INSTRUCTION,
      emptyContext,
    );

    const options: AgentLoopOptions = {
      llm,
      registry,
      tracker,
      workspaceRoot: process.cwd(),
      maxSteps: 5,
      confirm,
      systemInstruction,
      callbacks,
    };

    const loop = new AgentLoop(options);
    const result: AgentTurnResult = await loop.runTurn('Run echo_note');

    expect(result.stopReason).toBe('completed');
    expect(result.steps).toBe(2);
    expect(result.answer).toBe('Core loop finished offline.');
    expect(result.turnUsage.totalTokens).toBe(70);
    expect(result.cumulativeUsage.totalTokens).toBe(70);
    expect(confirm).not.toHaveBeenCalled();
    expect(events).toEqual([
      'llm_start:1',
      'llm_end:1',
      'tool_call:echo_note',
      'tool_result:echo_note:true',
      'llm_start:2',
      'llm_end:2',
    ]);
    expect(loop.history.length).toBeGreaterThanOrEqual(4);

    // Verify compactHistory also works offline through core-api types
    const compactResult: CompactResult = await loop.compactHistory();
    expect(compactResult.compacted).toBe(true);
    expect(compactResult.currentMessageCount).toBe(2);
  });

  it('exports the expected terminal-free core symbols', () => {
    expect(typeof AgentLoop).toBe('function');
    expect(typeof DEFAULT_SYSTEM_INSTRUCTION).toBe('string');
    expect(typeof COMPACTION_SYSTEM_INSTRUCTION).toBe('string');
    expect(typeof TokenTracker).toBe('function');
    expect(typeof ToolRegistry).toBe('function');
    expect(typeof truncateOutput).toBe('function');
    expect(typeof GeminiLlmClient).toBe('function');
    expect(typeof GeminiWebSearchClient).toBe('function');
    expect(typeof createDefaultTools).toBe('function');
    expect(typeof createLoadSkillTool).toBe('function');
    expect(typeof createWebSearchTool).toBe('function');
    expect(typeof createWebFetchTool).toBe('function');
    expect(typeof createNodeWebFetchTransport).toBe('function');
    expect(typeof resolveWorkspacePath).toBe('function');
    expect(typeof resolveContainedPath).toBe('function');
    expect(typeof isProtectedEnvFile).toBe('function');
    expect(typeof discoverAgentContext).toBe('function');
    expect(typeof resolveHomeDir).toBe('function');
    expect(typeof listPresets).toBe('function');
    expect(typeof resolvePreset).toBe('function');
    expect(typeof composeSystemInstruction).toBe('function');

    // Type-level check for WebSearchClient & WebFetchTransport contracts
    const searchClient: WebSearchClient = {
      search: async () => ({
        summary: '',
        sources: [],
        usage: { promptTokens: 0, candidatesTokens: 0, totalTokens: 0 },
      }),
    };
    const fetchTransport: WebFetchTransport = {
      fetch: async () => ({
        finalUrl: 'https://example.com',
        status: 200,
        contentType: 'text/plain',
        body: 'ok',
        truncatedBytes: false,
      }),
    };
    expect(createWebSearchTool(searchClient).definition.name).toBe('web_search');
    expect(createWebFetchTool(fetchTransport).definition.name).toBe('web_fetch');
  });

  it('never imports src/config.ts, src/cli.ts, src/ui/*, or node:readline (direct or transitive)', () => {
    const entryFile = path.join(SRC_ROOT, 'core-api.ts');
    const visited = new Set<string>();
    const queue: string[] = [entryFile];
    const forbiddenHits: string[] = [];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const normalized = path.resolve(current);
      if (visited.has(normalized)) {
        continue;
      }
      visited.add(normalized);

      const content = fs.readFileSync(normalized, 'utf8');
      const specifiers = extractImportSpecifiers(content);

      for (const specifier of specifiers) {
        if (
          specifier === 'node:readline' ||
          specifier === 'node:readline/promises' ||
          specifier === 'readline' ||
          specifier === 'readline/promises'
        ) {
          forbiddenHits.push(
            `${toPosixRelative(normalized)} -> ${specifier}`,
          );
          continue;
        }

        const resolved = resolveLocalTsImport(normalized, specifier);
        if (!resolved) {
          continue;
        }

        const relTarget = toPosixRelative(resolved);
        if (
          relTarget === 'src/config.ts' ||
          relTarget === 'src/cli.ts' ||
          relTarget.startsWith('src/ui/')
        ) {
          forbiddenHits.push(`${toPosixRelative(normalized)} -> ${relTarget}`);
          continue;
        }

        queue.push(resolved);
      }
    }

    expect(forbiddenHits).toEqual([]);
    expect(visited.size).toBeGreaterThan(1);
  });
});
