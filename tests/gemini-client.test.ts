import { Type, type GenerateContentParameters } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import {
  GeminiLlmClient,
  toGeminiContents,
  toGeminiTools,
  type GeminiGenerateContentResult,
  type GeminiModelsClient,
} from '../src/llm/gemini-client.js';
import type { ConversationMessage, ToolDefinition } from '../src/types.js';

describe('toGeminiContents', () => {
  it('converts user text, model text + function_call, and user function_response parts', () => {
    const messages: ConversationMessage[] = [
      {
        role: 'user',
        parts: [{ type: 'text', text: 'List the files in src.' }],
      },
      {
        role: 'model',
        parts: [
          { type: 'text', text: 'Let me check the directory.' },
          {
            type: 'function_call',
            name: 'list_files',
            args: { path: 'src', maxDepth: 2 },
          },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            type: 'function_response',
            name: 'list_files',
            response: { ok: true, output: 'types.ts\nconfig.ts' },
          },
        ],
      },
    ];

    const result = toGeminiContents(messages);

    expect(result).toEqual([
      {
        role: 'user',
        parts: [{ text: 'List the files in src.' }],
      },
      {
        role: 'model',
        parts: [
          { text: 'Let me check the directory.' },
          {
            functionCall: {
              name: 'list_files',
              args: { path: 'src', maxDepth: 2 },
            },
          },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'list_files',
              response: { ok: true, output: 'types.ts\nconfig.ts' },
            },
          },
        ],
      },
    ]);
  });
});

describe('toGeminiTools', () => {
  it('returns undefined for an empty tool list', () => {
    expect(toGeminiTools([])).toBeUndefined();
  });

  it('maps ToolDefinition[] to Gemini functionDeclarations with SDK Type enum', () => {
    const tools: ToolDefinition[] = [
      {
        name: 'read_file',
        description: 'Reads a UTF-8 file inside the workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path to read.' },
            startLine: {
              type: 'integer',
              description: 'Optional 1-indexed start line.',
            },
            options: {
              type: 'object',
              description: 'Nested options.',
              properties: {
                mode: {
                  type: 'string',
                  description: 'Read mode.',
                  enum: ['text', 'lines'],
                },
                tags: {
                  type: 'array',
                  description: 'Tag list.',
                  items: { type: 'string', description: 'Tag name.' },
                },
              },
              required: ['mode'],
            },
          },
          required: ['path'],
        },
      },
    ];

    const result = toGeminiTools(tools);

    expect(result).toEqual([
      {
        functionDeclarations: [
          {
            name: 'read_file',
            description: 'Reads a UTF-8 file inside the workspace.',
            parameters: {
              type: Type.OBJECT,
              properties: {
                path: {
                  type: Type.STRING,
                  description: 'Relative path to read.',
                },
                startLine: {
                  type: Type.INTEGER,
                  description: 'Optional 1-indexed start line.',
                },
                options: {
                  type: Type.OBJECT,
                  description: 'Nested options.',
                  properties: {
                    mode: {
                      type: Type.STRING,
                      description: 'Read mode.',
                      enum: ['text', 'lines'],
                    },
                    tags: {
                      type: Type.ARRAY,
                      description: 'Tag list.',
                      items: {
                        type: Type.STRING,
                        description: 'Tag name.',
                      },
                    },
                  },
                  required: ['mode'],
                },
              },
              required: ['path'],
            },
          },
        ],
      },
    ]);
  });
});

describe('GeminiLlmClient', () => {
  it('extracts plain text and usageMetadata from generateContent response', async () => {
    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => ({
      text: 'Hello from Gemini!',
      usageMetadata: {
        promptTokenCount: 12,
        candidatesTokenCount: 8,
        totalTokenCount: 20,
      },
    }));

    const mockClient: GeminiModelsClient = { generateContent };
    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: mockClient,
    });

    const response = await llm.generate({
      systemInstruction: 'Be concise.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
      tools: [],
    });

    expect(response).toEqual({
      text: 'Hello from Gemini!',
      functionCalls: [],
      usage: {
        promptTokens: 12,
        candidatesTokens: 8,
        totalTokens: 20,
      },
    });
  });

  it('extracts functionCalls and defaults text and missing usageMetadata safely', async () => {
    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => ({
      functionCalls: [
        { name: 'read_file', args: { path: 'src/types.ts' } },
        { name: 'list_files' },
      ],
    }));

    const mockClient: GeminiModelsClient = { generateContent };
    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: mockClient,
    });

    const response = await llm.generate({
      systemInstruction: 'Inspect files.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'Read types' }] }],
      tools: [],
    });

    expect(response).toEqual({
      text: '',
      functionCalls: [
        {
          type: 'function_call',
          name: 'read_file',
          args: { path: 'src/types.ts' },
        },
        {
          type: 'function_call',
          name: 'list_files',
          args: {},
        },
      ],
      usage: {
        promptTokens: 0,
        candidatesTokens: 0,
        totalTokens: 0,
      },
    });
  });

  it('forwards model, systemInstruction, contents, and tools to models.generateContent', async () => {
    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => ({ text: 'Done' }));

    const mockClient: GeminiModelsClient = { generateContent };
    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-2.5-flash',
      client: mockClient,
    });

    const tools: ToolDefinition[] = [
      {
        name: 'list_files',
        description: 'Lists files in workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Directory path.' },
          },
        },
      },
    ];

    await llm.generate({
      systemInstruction: 'You are Takt.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'List root' }] }],
      tools,
    });

    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(generateContent).toHaveBeenCalledWith({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: 'List root' }] }],
      config: {
        systemInstruction: 'You are Takt.',
        tools: [
          {
            functionDeclarations: [
              {
                name: 'list_files',
                description: 'Lists files in workspace.',
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    path: {
                      type: Type.STRING,
                      description: 'Directory path.',
                    },
                  },
                },
              },
            ],
          },
        ],
      },
    });
  });

  it('extracts non-thought text from candidates without triggering response.text getter', async () => {
    const textGetter = vi.fn(() => {
      throw new Error('response.text getter should not be accessed when candidates exist');
    });
    const fakeSdkResponse: GeminiGenerateContentResult = {
      get text(): string {
        return textGetter();
      },
      candidates: [
        {
          content: {
            parts: [
              { text: 'internal reasoning', thought: true },
              { text: 'Checking file...' },
            ],
          },
        },
      ],
      functionCalls: [{ name: 'read_file', args: { path: 'src/types.ts' } }],
      usageMetadata: {
        promptTokenCount: 30,
        candidatesTokenCount: 15,
        totalTokenCount: 45,
      },
    };

    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => fakeSdkResponse);

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: { generateContent },
    });

    const response = await llm.generate({
      systemInstruction: 'Be concise.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'Inspect' }] }],
      tools: [],
    });

    expect(textGetter).not.toHaveBeenCalled();
    expect(response.text).toBe('Checking file...');
    expect(response.functionCalls).toEqual([
      {
        type: 'function_call',
        name: 'read_file',
        args: { path: 'src/types.ts' },
      },
    ]);
  });

  it('redacts apiKey from thrown error messages', async () => {
    const secretKey = 'super-secret-api-key-value';
    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => {
      throw new Error(`Request failed with key=${secretKey} at endpoint`);
    });

    const llm = new GeminiLlmClient({
      apiKey: secretKey,
      model: 'gemini-flash-latest',
      client: { generateContent },
    });

    await expect(
      llm.generate({
        systemInstruction: 'Test',
        contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        tools: [],
      }),
    ).rejects.toThrow('Request failed with key=[REDACTED] at endpoint');
  });

  it('throws when constructing without a mock client and with an empty apiKey', () => {
    expect(
      () => new GeminiLlmClient({ apiKey: '   ', model: 'gemini-flash-latest' }),
    ).toThrow('Gemini API key is required.');
  });
});
