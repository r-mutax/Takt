import { describe, expect, it, vi } from 'vitest';
import {
  AgentLoop,
  DEFAULT_SYSTEM_INSTRUCTION,
} from '../src/core/agent-loop.js';
import { TokenTracker } from '../src/core/token-tracker.js';
import { ToolRegistry } from '../src/tools/registry.js';
import type {
  ConfirmHandler,
  LlmClient,
  LlmGenerateParams,
  LlmResponse,
  Tool,
  ToolResult,
} from '../src/types.js';

function createQueuedLlm(responses: LlmResponse[]): {
  llm: LlmClient;
  calls: LlmGenerateParams[];
} {
  const queue = [...responses];
  const calls: LlmGenerateParams[] = [];

  const llm: LlmClient = {
    async generate(params: LlmGenerateParams): Promise<LlmResponse> {
      calls.push(params);
      const next = queue.shift();
      if (!next) {
        throw new Error('Mock LLM queue exhausted');
      }
      return next;
    },
  };

  return { llm, calls };
}

function createStubTool(
  name: string,
  requiresConfirmation: boolean,
  executeSpy: (args: Record<string, unknown>) => Promise<ToolResult>,
): Tool {
  return {
    definition: {
      name,
      description: `Stub tool ${name}`,
      parameters: {
        type: 'object',
        properties: {
          input: { type: 'string', description: 'Input value' },
        },
      },
    },
    requiresConfirmation,
    execute: (args) => executeSpy(args),
  };
}

describe('TokenTracker', () => {
  it('tracks lastTurn, cumulative usage, budget checks, formatSummary, and reset', () => {
    const tracker = new TokenTracker(500);
    expect(tracker.budget).toBe(500);
    expect(tracker.isOverBudget()).toBe(false);
    expect(tracker.formatSummary()).toBe('in=0, out=0, session=0 / 500');

    tracker.record({ promptTokens: 120, candidatesTokens: 45, totalTokens: 165 });
    expect(tracker.lastTurn).toEqual({
      promptTokens: 120,
      candidatesTokens: 45,
      totalTokens: 165,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 120,
      candidatesTokens: 45,
      totalTokens: 165,
    });
    expect(tracker.formatSummary()).toBe('in=120, out=45, session=165 / 500');
    expect(tracker.isOverBudget()).toBe(false);

    tracker.record({ promptTokens: 300, candidatesTokens: 35, totalTokens: 335 });
    expect(tracker.cumulative.totalTokens).toBe(500);
    expect(tracker.isOverBudget()).toBe(true);

    tracker.reset();
    expect(tracker.lastTurn).toEqual({
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    });
    expect(tracker.cumulative).toEqual({
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    });
    expect(tracker.isOverBudget()).toBe(false);
  });
});

describe('AgentLoop', () => {
  it('uses a concise DEFAULT_SYSTEM_INSTRUCTION under 250 tokens', () => {
    const wordCount = DEFAULT_SYSTEM_INSTRUCTION.trim().split(/\s+/).length;
    expect(wordCount).toBeGreaterThan(10);
    expect(wordCount).toBeLessThan(150);
  });

  it('answers directly in 1 step when no function calls are requested', async () => {
    const { llm, calls } = createQueuedLlm([
      {
        text: 'Hello from Takt!',
        functionCalls: [],
        usage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
      },
    ]);
    const registry = new ToolRegistry([]);
    const tracker = new TokenTracker(5000);
    const confirm: ConfirmHandler = vi.fn(async () => true);

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 5,
      confirm,
    });

    const result = await loop.runTurn('Hi');

    expect(result).toEqual({
      answer: 'Hello from Takt!',
      steps: 1,
      stopReason: 'completed',
      turnUsage: { promptTokens: 50, candidatesTokens: 10, totalTokens: 60 },
      cumulativeUsage: {
        promptTokens: 50,
        candidatesTokens: 10,
        totalTokens: 60,
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.systemInstruction).toBe(DEFAULT_SYSTEM_INSTRUCTION);
    expect(calls[0]?.contents).toEqual([
      { role: 'user', parts: [{ type: 'text', text: 'Hi' }] },
    ]);
  });

  it('handles multi-step tool call -> tool result -> final answer and invokes callbacks', async () => {
    const readSpy = vi.fn(async (args: Record<string, unknown>) => ({
      ok: true,
      output: `contents of ${String(args.input)}`,
    }));
    const readTool = createStubTool('read_file', false, readSpy);
    const registry = new ToolRegistry([readTool]);
    const tracker = new TokenTracker(5000);
    const confirm: ConfirmHandler = vi.fn(async () => true);
    const onToolCall = vi.fn();
    const onToolResult = vi.fn();

    const { llm, calls } = createQueuedLlm([
      {
        functionCalls: [
          { type: 'function_call', name: 'read_file', args: { input: 'a.ts' } },
        ],
        usage: { promptTokens: 100, candidatesTokens: 20, totalTokens: 120 },
      },
      {
        text: 'Done reading a.ts.',
        functionCalls: [],
        usage: { promptTokens: 150, candidatesTokens: 30, totalTokens: 180 },
      },
    ]);

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 5,
      confirm,
      callbacks: { onToolCall, onToolResult },
    });

    const result = await loop.runTurn('Inspect a.ts');

    expect(result.stopReason).toBe('completed');
    expect(result.steps).toBe(2);
    expect(result.answer).toBe('Done reading a.ts.');
    expect(result.turnUsage).toEqual({
      promptTokens: 250,
      candidatesTokens: 50,
      totalTokens: 300,
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(onToolCall).toHaveBeenCalledWith('read_file', { input: 'a.ts' });
    expect(onToolResult).toHaveBeenCalledWith('read_file', {
      ok: true,
      output: 'contents of a.ts',
      truncated: false,
    });
    expect(calls[1]?.contents).toEqual([
      { role: 'user', parts: [{ type: 'text', text: 'Inspect a.ts' }] },
      {
        role: 'model',
        parts: [
          { type: 'function_call', name: 'read_file', args: { input: 'a.ts' } },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            type: 'function_response',
            name: 'read_file',
            response: {
              ok: true,
              output: 'contents of a.ts',
              truncated: false,
            },
          },
        ],
      },
    ]);
  });

  it('skips execution and returns denial response when confirmation is rejected, and executes when approved', async () => {
    const writeSpy = vi.fn(async () => ({
      ok: true,
      output: 'Wrote file',
    }));
    const writeTool = createStubTool('write_file', true, writeSpy);
    const registry = new ToolRegistry([writeTool]);

    // Case 1: Denied
    const deniedTracker = new TokenTracker(5000);
    const denyConfirm: ConfirmHandler = vi.fn(async () => false);
    const onToolResultDenied = vi.fn();
    const { llm: denyLlm, calls: denyCalls } = createQueuedLlm([
      {
        functionCalls: [
          {
            type: 'function_call',
            name: 'write_file',
            args: { input: 'secret.txt' },
          },
        ],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'Understood, I will not write the file.',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 15, totalTokens: 75 },
      },
    ]);

    const denyLoop = new AgentLoop({
      llm: denyLlm,
      registry,
      tracker: deniedTracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 5,
      confirm: denyConfirm,
      callbacks: { onToolResult: onToolResultDenied },
    });

    const denyResult = await denyLoop.runTurn('Write secret.txt');
    expect(denyResult.stopReason).toBe('completed');
    expect(denyResult.answer).toBe('Understood, I will not write the file.');
    expect(denyConfirm).toHaveBeenCalledWith('write_file', {
      input: 'secret.txt',
    });
    expect(writeSpy).not.toHaveBeenCalled();
    expect(onToolResultDenied).toHaveBeenCalledWith('write_file', {
      ok: false,
      output: 'User denied execution of this tool.',
    });
    expect(denyCalls[1]?.contents.at(-1)).toEqual({
      role: 'user',
      parts: [
        {
          type: 'function_response',
          name: 'write_file',
          response: {
            ok: false,
            output: 'User denied execution of this tool.',
          },
        },
      ],
    });

    // Case 2: Approved
    const approvedTracker = new TokenTracker(5000);
    const approveConfirm: ConfirmHandler = vi.fn(async () => true);
    const { llm: approveLlm } = createQueuedLlm([
      {
        functionCalls: [
          {
            type: 'function_call',
            name: 'write_file',
            args: { input: 'ok.txt' },
          },
        ],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'File written.',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 15, totalTokens: 75 },
      },
    ]);

    const approveLoop = new AgentLoop({
      llm: approveLlm,
      registry,
      tracker: approvedTracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 5,
      confirm: approveConfirm,
    });

    const approveResult = await approveLoop.runTurn('Write ok.txt');
    expect(approveResult.stopReason).toBe('completed');
    expect(approveResult.answer).toBe('File written.');
    expect(approveConfirm).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledTimes(1);
  });

  it('stops cleanly when maxSteps is reached', async () => {
    const toolSpy = vi.fn(async () => ({ ok: true, output: 'step output' }));
    const registry = new ToolRegistry([
      createStubTool('list_files', false, toolSpy),
    ]);
    const tracker = new TokenTracker(5000);
    const { llm, calls } = createQueuedLlm([
      {
        functionCalls: [
          { type: 'function_call', name: 'list_files', args: {} },
        ],
        usage: { promptTokens: 20, candidatesTokens: 10, totalTokens: 30 },
      },
      {
        functionCalls: [
          { type: 'function_call', name: 'list_files', args: {} },
        ],
        usage: { promptTokens: 25, candidatesTokens: 10, totalTokens: 35 },
      },
    ]);

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 2,
      confirm: async () => true,
    });

    const result = await loop.runTurn('Loop forever');

    expect(result.stopReason).toBe('max_steps');
    expect(result.steps).toBe(2);
    expect(result.turnUsage.totalTokens).toBe(65);
    expect(calls).toHaveLength(2);
    expect(toolSpy).toHaveBeenCalledTimes(2);
    // History ends cleanly on a model turn so subsequent REPL turns alternate roles
    expect(loop.history.at(-1)?.role).toBe('model');
    expect(loop.history.map((m) => m.role)).toEqual([
      'user',
      'model',
      'user',
      'model',
      'user',
      'model',
    ]);
  });

  it('stops on token_budget mid-turn before executing further tools and pre-turn without calling LLM', async () => {
    const toolSpy = vi.fn(async () => ({ ok: true, output: 'should not run' }));
    const registry = new ToolRegistry([
      createStubTool('read_file', false, toolSpy),
    ]);
    const tracker = new TokenTracker(100);
    const { llm, calls } = createQueuedLlm([
      {
        functionCalls: [
          { type: 'function_call', name: 'read_file', args: { input: 'a.ts' } },
        ],
        usage: { promptTokens: 80, candidatesTokens: 20, totalTokens: 100 },
      },
    ]);

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 5,
      confirm: async () => true,
    });

    // Mid-turn budget hit: LLM called once, reached 100/100, tool NOT executed
    const midResult = await loop.runTurn('Read a.ts');
    expect(midResult.stopReason).toBe('token_budget');
    expect(midResult.steps).toBe(1);
    expect(midResult.cumulativeUsage.totalTokens).toBe(100);
    expect(toolSpy).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    // History must not contain a dangling unexecuted function_call
    expect(loop.history.map((m) => m.role)).toEqual(['user', 'model']);
    expect(
      loop.history
        .flatMap((m) => m.parts)
        .some((p) => p.type === 'function_call'),
    ).toBe(false);

    // Pre-turn budget hit: LLM is NOT called at all
    const preResult = await loop.runTurn('Another turn');
    expect(preResult.stopReason).toBe('token_budget');
    expect(preResult.steps).toBe(0);
    expect(preResult.turnUsage.totalTokens).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('rolls back conversation history when llm.generate throws an error', async () => {
    const toolSpy = vi.fn(async () => ({ ok: true, output: 'step output' }));
    const registry = new ToolRegistry([
      createStubTool('list_files', false, toolSpy),
    ]);
    const tracker = new TokenTracker(5000);
    let callCount = 0;

    const flakyLlm: LlmClient = {
      async generate(): Promise<LlmResponse> {
        callCount++;
        if (callCount === 1) {
          return {
            text: 'First ok',
            functionCalls: [],
            usage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
          };
        }
        if (callCount === 2) {
          return {
            functionCalls: [
              { type: 'function_call', name: 'list_files', args: {} },
            ],
            usage: { promptTokens: 20, candidatesTokens: 10, totalTokens: 30 },
          };
        }
        throw new Error('Transient 503');
      },
    };

    const loop = new AgentLoop({
      llm: flakyLlm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 5,
      confirm: async () => true,
    });

    await loop.runTurn('Initial turn');
    expect(loop.history).toHaveLength(2);

    await expect(loop.runTurn('Failing turn')).rejects.toThrow('Transient 503');
    // Partial user/model/function_response messages from the failed turn must be rolled back
    expect(loop.history).toHaveLength(2);
    expect(loop.history.map((m) => m.role)).toEqual(['user', 'model']);
  });

  it('preserves history across turns and resets it with clearHistory()', async () => {
    const registry = new ToolRegistry([]);
    const tracker = new TokenTracker(5000);
    const { llm, calls } = createQueuedLlm([
      {
        text: 'First reply',
        functionCalls: [],
        usage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
      },
      {
        text: 'Second reply',
        functionCalls: [],
        usage: { promptTokens: 20, candidatesTokens: 5, totalTokens: 25 },
      },
      {
        text: 'Fresh reply',
        functionCalls: [],
        usage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
      },
    ]);

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 5,
      confirm: async () => true,
    });

    await loop.runTurn('Turn 1');
    await loop.runTurn('Turn 2');
    expect(calls[1]?.contents).toHaveLength(3);
    expect(loop.history).toHaveLength(4);

    loop.clearHistory();
    expect(loop.history).toHaveLength(0);

    await loop.runTurn('Turn 3');
    expect(calls[2]?.contents).toEqual([
      { role: 'user', parts: [{ type: 'text', text: 'Turn 3' }] },
    ]);
  });

  it('invokes onLlmStart and onLlmEnd in order across multi-step tool calls', async () => {
    const events: string[] = [];
    const readTool = createStubTool('read_file', false, async () => {
      events.push('execute');
      return { ok: true, output: 'file contents' };
    });
    const registry = new ToolRegistry([readTool]);
    const tracker = new TokenTracker(5000);

    const { llm } = createQueuedLlm([
      {
        functionCalls: [
          { type: 'function_call', name: 'read_file', args: { input: 'a.ts' } },
        ],
        usage: { promptTokens: 40, candidatesTokens: 10, totalTokens: 50 },
      },
      {
        text: 'All done.',
        functionCalls: [],
        usage: { promptTokens: 60, candidatesTokens: 15, totalTokens: 75 },
      },
    ]);

    const loop = new AgentLoop({
      llm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 4,
      confirm: async () => true,
      callbacks: {
        onLlmStart: (step, maxSteps) => {
          events.push(`llmStart:${step}/${maxSteps}`);
        },
        onLlmEnd: (step) => {
          events.push(`llmEnd:${step}`);
        },
        onToolCall: (name) => {
          events.push(`toolCall:${name}`);
        },
        onToolResult: (name) => {
          events.push(`toolResult:${name}`);
        },
      },
    });

    const result = await loop.runTurn('Read a.ts');
    expect(result.stopReason).toBe('completed');
    expect(events).toEqual([
      'llmStart:1/4',
      'llmEnd:1',
      'toolCall:read_file',
      'execute',
      'toolResult:read_file',
      'llmStart:2/4',
      'llmEnd:2',
    ]);
  });

  it('still invokes onLlmEnd in finally when llm.generate rejects', async () => {
    const events: string[] = [];
    const registry = new ToolRegistry([]);
    const tracker = new TokenTracker(5000);
    let stepCalls = 0;

    const rejectingLlm: LlmClient = {
      async generate(): Promise<LlmResponse> {
        stepCalls++;
        if (stepCalls === 1) {
          return {
            text: 'Ok',
            functionCalls: [],
            usage: { promptTokens: 10, candidatesTokens: 5, totalTokens: 15 },
          };
        }
        throw new Error('Network failure');
      },
    };

    const loop = new AgentLoop({
      llm: rejectingLlm,
      registry,
      tracker,
      workspaceRoot: 'C:\\workspace',
      maxSteps: 3,
      confirm: async () => true,
      callbacks: {
        onLlmStart: (step, maxSteps) => {
          events.push(`llmStart:${step}/${maxSteps}`);
        },
        onLlmEnd: (step) => {
          events.push(`llmEnd:${step}`);
        },
      },
    });

    await loop.runTurn('Turn 1');
    await expect(loop.runTurn('Turn 2')).rejects.toThrow('Network failure');
    expect(events).toEqual([
      'llmStart:1/3',
      'llmEnd:1',
      'llmStart:1/3',
      'llmEnd:1',
    ]);
    expect(loop.history).toHaveLength(2);
  });
});
