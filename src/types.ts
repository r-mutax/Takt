/** Token counts reported by an LLM turn. */
export interface TokenUsage {
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
}

/** Supported JSON Schema types for tool parameter definitions. */
export type ToolParameterType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'array'
  | 'object';

/** JSON Schema property subset used in tool declarations. */
export interface ToolParameterProperty {
  type: ToolParameterType;
  description: string;
  enum?: string[];
  items?: ToolParameterProperty;
  properties?: Record<string, ToolParameterProperty>;
  required?: string[];
}

/** Top-level object JSON Schema for a tool's parameters. */
export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  required?: string[];
}

/** Provider-agnostic tool declaration exposed to the LLM. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
}

/** Plain text part within a conversation message. */
export interface TextPart {
  type: 'text';
  text: string;
}

/** Model-requested function/tool invocation part. */
export interface FunctionCallPart {
  type: 'function_call';
  name: string;
  args: Record<string, unknown>;
}

/** Tool execution result part returned to the model. */
export interface FunctionResponsePart {
  type: 'function_response';
  name: string;
  response: Record<string, unknown>;
}

/** Union of all supported conversation message parts. */
export type MessagePart = TextPart | FunctionCallPart | FunctionResponsePart;

/** Provider-agnostic conversation turn stored in loop history. */
export interface ConversationMessage {
  role: 'user' | 'model';
  parts: MessagePart[];
}

/** Input parameters for a single LLM generation call. */
export interface LlmGenerateParams {
  systemInstruction: string;
  contents: ConversationMessage[];
  tools: ToolDefinition[];
  signal?: AbortSignal;
  onTextDelta?: (chunk: string) => void;
}

/** Normalized output returned by an LlmClient. */
export interface LlmResponse {
  text?: string;
  functionCalls: FunctionCallPart[];
  usage: TokenUsage;
}

/** Provider-agnostic LLM client contract. */
export interface LlmClient {
  generate(params: LlmGenerateParams): Promise<LlmResponse>;
}

/** Execution context passed to each tool invocation. */
export interface ToolContext {
  workspaceRoot: string;
  remainingTokenBudget?: number;
  signal?: AbortSignal;
}

/** Standardized outcome returned by a tool execution. */
export interface ToolResult {
  ok: boolean;
  output: string;
  truncated?: boolean;
  usage?: TokenUsage;
}

/** Execution mode controlling which tool capabilities are permitted. */
export type ExecutionMode = 'default' | 'no-exec' | 'readonly';

/** Capability category used to gate tools by execution mode. */
export type ToolCapability = 'read' | 'write' | 'exec' | 'network';

/** Workspace tool contract registered in ToolRegistry. */
export interface Tool {
  definition: ToolDefinition;
  capability: ToolCapability;
  requiresConfirmation: boolean;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/** Interactive confirmation callback invoked before mutating/executing tools. */
export type ConfirmHandler = (
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<boolean>;

/** Runtime configuration resolved from CLI flags, environment, .env, and defaults. */
export interface TaktConfig {
  apiKey: string;
  model: string;
  maxSteps: number;
  tokenBudget: number;
  maxOutputChars: number;
  workspaceRoot: string;
  autoApprove: boolean;
  mode: ExecutionMode;
  preset: string;
  noContext: boolean;
  webSearch: boolean;
  webFetch: boolean;
  prompt?: string;
  resume?: string;
  showHelp: boolean;
  noColor: boolean;
  showVersion: boolean;
}
