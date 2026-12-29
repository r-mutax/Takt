import type {
  ConfirmHandler,
  ConversationMessage,
  FunctionCallPart,
  FunctionResponsePart,
  LlmClient,
  LlmResponse,
  MessagePart,
  TokenUsage,
  ToolResult,
} from '../types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { TokenTracker } from './token-tracker.js';

/** Concise default system prompt (< 250 tokens) emphasizing token efficiency. */
export const DEFAULT_SYSTEM_INSTRUCTION =
  'You are Takt, a minimal CLI coding agent operating inside the user workspace. ' +
  'Read only the files needed for the task, inspect relevant sections before editing, and verify changes when appropriate. ' +
  'Use tools carefully with exact arguments, avoid redundant calls, and keep outputs concise. ' +
  "Answer clearly in the user's language.";

/** Optional UI observability hooks invoked around LLM calls and tool execution. */
export interface AgentLoopCallbacks {
  onLlmStart?: (step: number, maxSteps: number) => void;
  onLlmEnd?: (step: number) => void;
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
  onToolResult?: (name: string, result: ToolResult) => void;
}

/** Result returned by a single user turn in AgentLoop. */
export interface AgentTurnResult {
  answer: string;
  steps: number;
  stopReason: 'completed' | 'max_steps' | 'token_budget';
  turnUsage: TokenUsage;
  cumulativeUsage: TokenUsage;
}

/** Dependency-injected configuration for AgentLoop. */
export interface AgentLoopOptions {
  llm: LlmClient;
  registry: ToolRegistry;
  tracker: TokenTracker;
  workspaceRoot: string;
  maxSteps: number;
  confirm: ConfirmHandler;
  systemInstruction?: string;
  callbacks?: AgentLoopCallbacks;
}

/**
 * Coordinates the ReAct tool-calling loop with step and token-budget guards.
 */
export class AgentLoop {
  private readonly llm: LlmClient;
  private readonly registry: ToolRegistry;
  private readonly tracker: TokenTracker;
  private readonly workspaceRoot: string;
  private readonly maxSteps: number;
  private readonly confirm: ConfirmHandler;
  private readonly systemInstruction: string;
  private readonly callbacks?: AgentLoopCallbacks;
  private _history: ConversationMessage[] = [];

  constructor(options: AgentLoopOptions) {
    this.llm = options.llm;
    this.registry = options.registry;
    this.tracker = options.tracker;
    this.workspaceRoot = options.workspaceRoot;
    this.maxSteps = options.maxSteps;
    this.confirm = options.confirm;
    this.systemInstruction =
      options.systemInstruction ?? DEFAULT_SYSTEM_INSTRUCTION;
    this.callbacks = options.callbacks;
  }

  /** Read-only view of conversation history accumulated across turns. */
  get history(): readonly ConversationMessage[] {
    return this._history;
  }

  /** Clears conversation history for a fresh session/context. */
  clearHistory(): void {
    this._history = [];
  }

  /** Executes one user turn, running tool calls up to maxSteps or tokenBudget. */
  async runTurn(userInput: string): Promise<AgentTurnResult> {
    const turnUsage: TokenUsage = {
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    };

    if (this.tracker.isOverBudget()) {
      return {
        answer: `Token budget exceeded (${this.tracker.formatSummary()}).`,
        steps: 0,
        stopReason: 'token_budget',
        turnUsage,
        cumulativeUsage: this.tracker.cumulative,
      };
    }

    const historyStart = this._history.length;
    this._history.push({
      role: 'user',
      parts: [{ type: 'text', text: userInput }],
    });

    const limit = Math.max(0, this.maxSteps);

    try {
      for (let step = 1; step <= limit; step++) {
        let response: LlmResponse;
        this.callbacks?.onLlmStart?.(step, limit);
        try {
          response = await this.llm.generate({
            systemInstruction: this.systemInstruction,
            contents: [...this._history],
            tools: this.registry.getDefinitions(),
          });
        } finally {
          this.callbacks?.onLlmEnd?.(step);
        }

        this.tracker.record(response.usage);
        turnUsage.promptTokens += response.usage.promptTokens;
        turnUsage.candidatesTokens += response.usage.candidatesTokens;
        turnUsage.totalTokens += response.usage.totalTokens;

        if (response.functionCalls.length === 0) {
          this._history.push({
            role: 'model',
            parts: this.buildModelParts(response.text, []),
          });
          return {
            answer: response.text ?? '',
            steps: step,
            stopReason: 'completed',
            turnUsage,
            cumulativeUsage: this.tracker.cumulative,
          };
        }

        if (this.tracker.isOverBudget()) {
          const stopAnswer = `Stopped before executing further tools: token budget exceeded (${this.tracker.formatTurnSummary(turnUsage)}).`;
          this._history.push({
            role: 'model',
            parts: [{ type: 'text', text: stopAnswer }],
          });
          return {
            answer: stopAnswer,
            steps: step,
            stopReason: 'token_budget',
            turnUsage,
            cumulativeUsage: this.tracker.cumulative,
          };
        }

        this._history.push({
          role: 'model',
          parts: this.buildModelParts(response.text, response.functionCalls),
        });

        const functionResponses = await this.executeFunctionCalls(
          response.functionCalls,
        );
        this._history.push({
          role: 'user',
          parts: functionResponses,
        });
      }

      const maxStepsAnswer = `Stopped after reaching max steps (${limit}) without a final answer.`;
      this._history.push({
        role: 'model',
        parts: [{ type: 'text', text: maxStepsAnswer }],
      });

      return {
        answer: maxStepsAnswer,
        steps: limit,
        stopReason: 'max_steps',
        turnUsage,
        cumulativeUsage: this.tracker.cumulative,
      };
    } catch (error: unknown) {
      this._history.length = historyStart;
      throw error;
    }
  }

  private buildModelParts(
    text: string | undefined,
    functionCalls: FunctionCallPart[],
  ): MessagePart[] {
    const parts: MessagePart[] = [];
    if (text !== undefined && text.length > 0) {
      parts.push({ type: 'text', text });
    }
    for (const call of functionCalls) {
      parts.push(call);
    }
    if (parts.length === 0) {
      parts.push({ type: 'text', text: text ?? '' });
    }
    return parts;
  }

  private async executeFunctionCalls(
    calls: FunctionCallPart[],
  ): Promise<FunctionResponsePart[]> {
    const responses: FunctionResponsePart[] = [];

    for (const call of calls) {
      this.callbacks?.onToolCall?.(call.name, call.args);

      const result = await this.executeSingleCall(call);
      this.callbacks?.onToolResult?.(call.name, result);

      const responsePayload: Record<string, unknown> = {
        ok: result.ok,
        output: result.output,
      };
      if (result.truncated !== undefined) {
        responsePayload.truncated = result.truncated;
      }

      responses.push({
        type: 'function_response',
        name: call.name,
        response: responsePayload,
      });
    }

    return responses;
  }

  private async executeSingleCall(call: FunctionCallPart): Promise<ToolResult> {
    const tool = this.registry.get(call.name);

    if (tool?.requiresConfirmation) {
      const approved = await this.confirm(call.name, call.args);
      if (!approved) {
        return {
          ok: false,
          output: 'User denied execution of this tool.',
        };
      }
    }

    return this.registry.execute(call.name, call.args, {
      workspaceRoot: this.workspaceRoot,
    });
  }
}
