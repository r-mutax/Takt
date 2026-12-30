import type {
  ExecutionMode,
  Tool,
  ToolCapability,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../types.js';

const DEFAULT_MAX_OUTPUT_CHARS = 8000;

const ALLOWED_CAPABILITIES: Record<ExecutionMode, ReadonlySet<ToolCapability>> =
  {
    default: new Set<ToolCapability>(['read', 'write', 'exec', 'network']),
    'no-exec': new Set<ToolCapability>(['read', 'write', 'network']),
    readonly: new Set<ToolCapability>(['read']),
  };

/** Returns whether a tool capability is permitted in the given execution mode. */
export function isCapabilityAllowed(
  capability: ToolCapability,
  mode: ExecutionMode,
): boolean {
  return ALLOWED_CAPABILITIES[mode].has(capability);
}

/**
 * Truncates long tool outputs to save tokens while preserving the head (60%)
 * and tail (25%) of `maxChars` with an explicit omission marker.
 */
export function truncateOutput(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (maxChars <= 0) {
    return { text: '', truncated: text.length > 0 };
  }

  if (text.length <= maxChars) {
    return { text, truncated: false };
  }

  const headChars = Math.floor(maxChars * 0.6);
  const tailChars = Math.floor(maxChars * 0.25);
  const omitted = text.length - headChars - tailChars;
  const head = text.slice(0, headChars);
  const tail = tailChars > 0 ? text.slice(text.length - tailChars) : '';

  return {
    text: `${head}\n... [truncated ${omitted} chars to save tokens] ...\n${tail}`,
    truncated: true,
  };
}

/**
 * Registry of workspace tools with safe error wrapping and output truncation.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();
  private readonly maxOutputChars: number;
  private mode: ExecutionMode;

  constructor(
    tools: Tool[],
    maxOutputChars = DEFAULT_MAX_OUTPUT_CHARS,
    mode: ExecutionMode = 'default',
  ) {
    this.maxOutputChars = maxOutputChars;
    this.mode = mode;
    for (const tool of tools) {
      this.tools.set(tool.definition.name, tool);
    }
  }

  /** Returns the current execution mode. */
  getMode(): ExecutionMode {
    return this.mode;
  }

  /** Updates the active execution mode. */
  setMode(mode: ExecutionMode): void {
    this.mode = mode;
  }

  /** Returns whether the given tool is permitted under the active mode (fails closed). */
  isAllowed(tool: Tool): boolean {
    if (tool.capability === undefined) {
      return false;
    }
    return isCapabilityAllowed(tool.capability, this.mode);
  }

  /** Returns provider-agnostic definitions for tools allowed in the active mode. */
  getDefinitions(): ToolDefinition[] {
    const definitions: ToolDefinition[] = [];
    for (const tool of this.tools.values()) {
      if (this.isAllowed(tool)) {
        definitions.push(tool.definition);
      }
    }
    return definitions;
  }

  /** Looks up a registered tool by name. */
  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  /** Executes a named tool safely and applies output truncation. */
  async execute(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        ok: false,
        output: `Error: Unknown tool "${name}"`,
        truncated: false,
      };
    }

    if (!this.isAllowed(tool)) {
      const capability = tool.capability ?? 'unspecified';
      return {
        ok: false,
        output: `Error: Tool "${name}" (capability: ${capability}) is disabled in "${this.mode}" mode.`,
        truncated: false,
      };
    }

    try {
      const result = await tool.execute(args, ctx);
      const { text, truncated } = truncateOutput(
        result.output,
        this.maxOutputChars,
      );
      return {
        ok: result.ok,
        output: text,
        truncated: Boolean(result.truncated || truncated),
        ...(result.usage !== undefined ? { usage: result.usage } : {}),
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const { text, truncated } = truncateOutput(
        `Error: ${message}`,
        this.maxOutputChars,
      );
      return {
        ok: false,
        output: text,
        truncated,
      };
    }
  }
}
