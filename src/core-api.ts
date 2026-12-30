// Terminal-free public Core API barrel for non-CLI hosts (e.g., VS Code extension).
// Must never import src/config.ts, src/cli.ts, src/ui/*, or node:readline.

export type * from './types.js';

export {
  AgentLoop,
  COMPACTION_SYSTEM_INSTRUCTION,
  DEFAULT_SYSTEM_INSTRUCTION,
  type AgentLoopCallbacks,
  type AgentLoopOptions,
  type AgentTurnResult,
  type CompactResult,
} from './core/agent-loop.js';

export { TokenTracker } from './core/token-tracker.js';

export {
  GeminiLlmClient,
  type GeminiGenerateContentResult,
  type GeminiLlmClientOptions,
  type GeminiModelsClient,
} from './llm/gemini-client.js';

export {
  GeminiWebSearchClient,
  type GeminiWebSearchClientOptions,
} from './llm/gemini-web-search.js';

export {
  ToolRegistry,
  createDefaultTools,
  createLoadSkillTool,
  resolveWorkspacePath,
  truncateOutput,
} from './tools/index.js';

export {
  isProtectedEnvFile,
  resolveContainedPath,
} from './tools/workspace-path.js';

export {
  createWebSearchTool,
  type WebSearchClient,
  type WebSearchParams,
  type WebSearchResponse,
  type WebSearchSource,
  type WebSearchToolOptions,
} from './tools/web-search.js';

export {
  createWebFetchTool,
  type WebFetchToolOptions,
} from './tools/web-fetch.js';

export {
  createNodeWebFetchTransport,
  type WebFetchTransport,
  type WebFetchTransportParams,
  type WebFetchTransportResult,
} from './tools/web-fetch-transport.js';

export {
  discoverAgentContext,
  resolveHomeDir,
  type ContextSourceScope,
  type DiscoverAgentContextOptions,
  type DiscoveredContext,
  type DiscoveredSkill,
} from './context/discovery.js';

export {
  composeSystemInstruction,
  listPresets,
  resolvePreset,
  type PresetInfo,
  type PresetSource,
  type PromptContextInput,
  type ResolvedPreset,
} from './context/prompt.js';
