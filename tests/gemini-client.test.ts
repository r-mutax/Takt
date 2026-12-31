import { Type, type GenerateContentParameters } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import {
  GeminiLlmClient,
  toGeminiContents,
  toGeminiTools,
  toSanitizedError,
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

  it('propagates signal to config.abortSignal for generateContent', async () => {
    const controller = new AbortController();
    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => ({ text: 'OK' }));

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: { generateContent },
    });

    await llm.generate({
      systemInstruction: 'Be concise.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
      tools: [],
      signal: controller.signal,
    });

    expect(generateContent).toHaveBeenCalledWith({
      model: 'gemini-flash-latest',
      contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
      config: {
        systemInstruction: 'Be concise.',
        tools: undefined,
        abortSignal: controller.signal,
      },
    });
  });

  it('streams non-thought text deltas, accumulates functionCalls, and uses latest usageMetadata', async () => {
    const controller = new AbortController();
    const chunks: GeminiGenerateContentResult[] = [
      {
        candidates: [
          {
            content: {
              parts: [
                { text: 'internal chain of thought', thought: true },
                { text: '' },
              ],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              parts: [
                { text: 'more thoughts', thought: true },
                { text: 'Hello ' },
              ],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 15,
          candidatesTokenCount: 3,
          totalTokenCount: 18,
        },
      },
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'world!' }],
            },
          },
        ],
        functionCalls: [{ name: 'read_file', args: { path: 'src/types.ts' } }],
      },
      {
        text: '',
        functionCalls: [{ name: 'list_files' }],
        usageMetadata: {
          promptTokenCount: 15,
          candidatesTokenCount: 12,
          totalTokenCount: 27,
        },
      },
      {
        // Chunk without usageMetadata should not reset previously received totals.
        candidates: [{ content: { parts: [] } }],
      },
    ];

    async function* makeStream(): AsyncGenerator<GeminiGenerateContentResult> {
      for (const chunk of chunks) {
        yield chunk;
      }
    }

    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >();
    const generateContentStream = vi.fn<
      (
        params: GenerateContentParameters,
      ) => Promise<AsyncIterable<GeminiGenerateContentResult>>
    >(async () => makeStream());

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-2.5-flash',
      client: { generateContent, generateContentStream },
    });

    const deltas: string[] = [];
    const response = await llm.generate({
      systemInstruction: 'Be concise.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'Inspect' }] }],
      tools: [],
      signal: controller.signal,
      onTextDelta: (delta) => {
        deltas.push(delta);
      },
    });

    expect(generateContent).not.toHaveBeenCalled();
    expect(generateContentStream).toHaveBeenCalledWith({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: 'Inspect' }] }],
      config: {
        systemInstruction: 'Be concise.',
        tools: undefined,
        abortSignal: controller.signal,
      },
    });
    expect(deltas).toEqual(['Hello ', 'world!']);
    expect(response).toEqual({
      text: 'Hello world!',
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
        promptTokens: 15,
        candidatesTokens: 12,
        totalTokens: 27,
      },
    });
  });

  it('falls back to generateContent when generateContentStream is unavailable', async () => {
    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => ({
      text: 'Fallback response',
      usageMetadata: {
        promptTokenCount: 5,
        candidatesTokenCount: 4,
        totalTokenCount: 9,
      },
    }));

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: { generateContent },
    });

    const deltas: string[] = [];
    const response = await llm.generate({
      systemInstruction: 'Be concise.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
      tools: [],
      onTextDelta: (delta) => {
        deltas.push(delta);
      },
    });

    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(deltas).toEqual([]);
    expect(response).toEqual({
      text: 'Fallback response',
      functionCalls: [],
      usage: {
        promptTokens: 5,
        candidatesTokens: 4,
        totalTokens: 9,
      },
    });
  });

  it('uses generateContent when onTextDelta is omitted even if generateContentStream exists', async () => {
    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >(async () => ({ text: 'Non-streaming' }));
    const generateContentStream = vi.fn<
      (
        params: GenerateContentParameters,
      ) => Promise<AsyncIterable<GeminiGenerateContentResult>>
    >();

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: { generateContent, generateContentStream },
    });

    const response = await llm.generate({
      systemInstruction: 'Be concise.',
      contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
      tools: [],
    });

    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(generateContentStream).not.toHaveBeenCalled();
    expect(response.text).toBe('Non-streaming');
  });

  it('throws AbortError immediately on pre-aborted signal without starting stream', async () => {
    const controller = new AbortController();
    controller.abort();

    const generateContent = vi.fn<
      (params: GenerateContentParameters) => Promise<GeminiGenerateContentResult>
    >();
    const generateContentStream = vi.fn<
      (
        params: GenerateContentParameters,
      ) => Promise<AsyncIterable<GeminiGenerateContentResult>>
    >();

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: { generateContent, generateContentStream },
    });

    const onTextDelta = vi.fn();
    await expect(
      llm.generate({
        systemInstruction: 'Be concise.',
        contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        tools: [],
        signal: controller.signal,
        onTextDelta,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(generateContentStream).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
    expect(onTextDelta).not.toHaveBeenCalled();
  });

  it('calls iterator.return() and throws AbortError if aborted before first chunk', async () => {
    const controller = new AbortController();
    const nextSpy = vi.fn(async () => ({
      value: { text: 'should not emit' } as GeminiGenerateContentResult,
      done: false as const,
    }));
    const returnSpy = vi.fn(async () => ({
      value: undefined,
      done: true as const,
    }));

    const mockStream: AsyncIterable<GeminiGenerateContentResult> = {
      [Symbol.asyncIterator]() {
        return {
          next: nextSpy,
          return: returnSpy,
        };
      },
    };

    const generateContentStream = vi.fn(async () => {
      controller.abort();
      return mockStream;
    });

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: { generateContent: vi.fn(), generateContentStream },
    });

    const deltas: string[] = [];
    await expect(
      llm.generate({
        systemInstruction: 'Test',
        contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        tools: [],
        signal: controller.signal,
        onTextDelta: (delta) => deltas.push(delta),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(nextSpy).not.toHaveBeenCalled();
    expect(returnSpy).toHaveBeenCalledTimes(1);
    expect(deltas).toEqual([]);
  });

  it('calls iterator.return() and throws AbortError on mid-stream abort', async () => {
    const controller = new AbortController();
    const returnSpy = vi.fn(async () => ({
      value: undefined,
      done: true as const,
    }));
    let index = 0;
    const chunks: GeminiGenerateContentResult[] = [
      { text: 'first ' },
      { text: 'second ' },
      { text: 'third' },
    ];

    const mockStream: AsyncIterable<GeminiGenerateContentResult> = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            if (index >= chunks.length) {
              return { value: undefined, done: true as const };
            }
            const value = chunks[index++];
            return { value, done: false as const };
          },
          return: returnSpy,
        };
      },
    };

    const llm = new GeminiLlmClient({
      apiKey: 'fake-test-key',
      model: 'gemini-flash-latest',
      client: {
        generateContent: vi.fn(),
        generateContentStream: vi.fn(async () => mockStream),
      },
    });

    const deltas: string[] = [];
    await expect(
      llm.generate({
        systemInstruction: 'Test',
        contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        tools: [],
        signal: controller.signal,
        onTextDelta: (delta) => {
          deltas.push(delta);
          controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(deltas).toEqual(['first ']);
    expect(returnSpy).toHaveBeenCalledTimes(1);
  });

  it('redacts apiKey from stream errors including error.cause and iterator.return() errors', async () => {
    const secretKey = 'super-secret-stream-key';
    const causeErr = new Error(`Upstream rejected key=${secretKey}`);
    const streamErr = new Error(`Stream failed for key=${secretKey}`, {
      cause: causeErr,
    });

    const llm = new GeminiLlmClient({
      apiKey: secretKey,
      model: 'gemini-flash-latest',
      client: {
        generateContent: vi.fn(),
        generateContentStream: vi.fn(async () => ({
          async *[Symbol.asyncIterator]() {
            yield { text: 'partial' };
            throw streamErr;
          },
        })),
      },
    });

    let caught: unknown;
    try {
      await llm.generate({
        systemInstruction: 'Test',
        contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        tools: [],
        onTextDelta: () => {},
      });
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error;
    expect(err.message).toBe('Stream failed for key=[REDACTED]');
    expect(err.message).not.toContain(secretKey);
    expect(err.stack ?? '').not.toContain(secretKey);
    expect(err.cause).toBeInstanceOf(Error);
    expect((err.cause as Error).message).toBe(
      'Upstream rejected key=[REDACTED]',
    );

    // Also verify redaction when iterator.return() fails during abort cleanup.
    const controller = new AbortController();
    const cleanupLlm = new GeminiLlmClient({
      apiKey: secretKey,
      model: 'gemini-flash-latest',
      client: {
        generateContent: vi.fn(),
        generateContentStream: vi.fn(async () => ({
          [Symbol.asyncIterator]() {
            return {
              async next() {
                controller.abort();
                return { value: { text: 'late chunk' }, done: false as const };
              },
              async return() {
                throw new Error(`Close failed with ${secretKey}`);
              },
            };
          },
        })),
      },
    });

    await expect(
      cleanupLlm.generate({
        systemInstruction: 'Test',
        contents: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        tools: [],
        signal: controller.signal,
        onTextDelta: () => {},
      }),
    ).rejects.toThrow('Close failed with [REDACTED]');
  });

  it('preserves DOMException AbortError identity and redacts apiKey in message/cause', () => {
    const secretKey = 'secret-abort-key';

    const cleanDomAbort = new DOMException('Request aborted', 'AbortError');
    const cleanResult = toSanitizedError(cleanDomAbort, secretKey);
    expect(cleanResult).toBe(cleanDomAbort);
    expect(cleanResult.name).toBe('AbortError');

    const leakyDomAbort = new DOMException(
      `Aborted request for ${secretKey}`,
      'AbortError',
    );
    const sanitizedDom = toSanitizedError(leakyDomAbort, secretKey);
    expect(sanitizedDom.name).toBe('AbortError');
    expect(sanitizedDom.message).toBe('Aborted request for [REDACTED]');

    const leakyCauseOnly = new Error('Outer error', {
      cause: { endpoint: `https://api.example.com?key=${secretKey}` },
    });
    const sanitizedCauseOnly = toSanitizedError(leakyCauseOnly, secretKey);
    expect(sanitizedCauseOnly.message).toBe('Outer error');
    expect(sanitizedCauseOnly.cause).toEqual({
      endpoint: 'https://api.example.com?key=[REDACTED]',
    });

    const plainAbort = {
      name: 'AbortError',
      message: `Cancelled ${secretKey}`,
      cause: `detail=${secretKey}`,
    };
    const sanitizedPlainAbort = toSanitizedError(plainAbort, secretKey);
    expect(sanitizedPlainAbort.name).toBe('AbortError');
    expect(sanitizedPlainAbort.message).toBe('Cancelled [REDACTED]');
    expect(sanitizedPlainAbort.cause).toBe('detail=[REDACTED]');
  });
});
