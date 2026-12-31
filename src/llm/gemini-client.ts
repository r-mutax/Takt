import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
  type GenerateContentParameters,
  type Part,
  type Schema,
  type Tool,
} from '@google/genai';
import type {
  ConversationMessage,
  FunctionCallPart,
  LlmClient,
  LlmGenerateParams,
  LlmResponse,
  MessagePart,
  TokenUsage,
  ToolDefinition,
  ToolParameterProperty,
  ToolParameterType,
} from '../types.js';

/** Minimal subset of the Gemini SDK response consumed by GeminiLlmClient. */
export interface GeminiGenerateContentResult {
  readonly text?: string;
  readonly candidates?: ReadonlyArray<{
    readonly content?: {
      readonly parts?: ReadonlyArray<{
        readonly text?: string;
        readonly thought?: boolean;
      }>;
    };
    readonly groundingMetadata?: {
      readonly groundingChunks?: ReadonlyArray<{
        readonly web?: {
          readonly title?: string;
          readonly uri?: string;
        };
      }>;
    };
  }>;
  readonly functionCalls?: FunctionCall[];
  readonly usageMetadata?: {
    readonly promptTokenCount?: number;
    readonly candidatesTokenCount?: number;
    readonly totalTokenCount?: number;
  };
}

/** Minimal SDK transport interface matching GoogleGenAI.models for DI testing. */
export interface GeminiModelsClient {
  generateContent(
    params: GenerateContentParameters,
  ): Promise<GeminiGenerateContentResult>;
  generateContentStream?(
    params: GenerateContentParameters,
  ): Promise<AsyncIterable<GeminiGenerateContentResult>>;
}

/** Options for constructing a GeminiLlmClient instance. */
export interface GeminiLlmClientOptions {
  apiKey: string;
  model: string;
  client?: GeminiModelsClient;
}

const PARAMETER_TYPE_MAP: Record<ToolParameterType, Type> = {
  string: Type.STRING,
  number: Type.NUMBER,
  integer: Type.INTEGER,
  boolean: Type.BOOLEAN,
  array: Type.ARRAY,
  object: Type.OBJECT,
};

function toGeminiPart(part: MessagePart): Part {
  switch (part.type) {
    case 'text':
      return { text: part.text };
    case 'function_call':
      return {
        functionCall: {
          name: part.name,
          args: part.args,
        },
      };
    case 'function_response':
      return {
        functionResponse: {
          name: part.name,
          response: part.response,
        },
      };
  }
}

/**
 * Converts internal provider-agnostic ConversationMessage[] history
 * into Gemini SDK Content[] objects.
 */
export function toGeminiContents(messages: ConversationMessage[]): Content[] {
  return messages.map((message) => ({
    role: message.role,
    parts: message.parts.map(toGeminiPart),
  }));
}

function mapSchemaProperties(
  properties: Record<string, ToolParameterProperty>,
): Record<string, Schema> {
  const mapped: Record<string, Schema> = {};
  for (const [key, prop] of Object.entries(properties)) {
    mapped[key] = toGeminiSchema(prop);
  }
  return mapped;
}

function toGeminiSchema(prop: ToolParameterProperty): Schema {
  const schema: Schema = {
    type: PARAMETER_TYPE_MAP[prop.type],
    description: prop.description,
  };

  if (prop.enum !== undefined) {
    schema.enum = prop.enum;
  }
  if (prop.items !== undefined) {
    schema.items = toGeminiSchema(prop.items);
  }
  if (prop.properties !== undefined) {
    schema.properties = mapSchemaProperties(prop.properties);
  }
  if (prop.required !== undefined) {
    schema.required = prop.required;
  }

  return schema;
}

/**
 * Converts ToolDefinition[] into Gemini SDK Tool[] declarations.
 * Returns undefined when no tools are supplied.
 */
export function toGeminiTools(tools: ToolDefinition[]): Tool[] | undefined {
  if (tools.length === 0) {
    return undefined;
  }

  const functionDeclarations: FunctionDeclaration[] = tools.map((tool) => {
    const parameters: Schema = {
      type: Type.OBJECT,
      properties: mapSchemaProperties(tool.parameters.properties),
    };

    if (tool.parameters.required !== undefined) {
      parameters.required = tool.parameters.required;
    }

    return {
      name: tool.name,
      description: tool.description,
      parameters,
    };
  });

  return [{ functionDeclarations }];
}

/** Extracts non-thought text from Gemini response candidates or falls back to response.text. */
export function extractResponseText(
  response: GeminiGenerateContentResult,
): string {
  if (response.candidates !== undefined) {
    const parts = response.candidates[0]?.content?.parts;
    if (!parts || parts.length === 0) {
      return '';
    }
    const textChunks: string[] = [];
    for (const part of parts) {
      if (typeof part.text === 'string' && !part.thought) {
        textChunks.push(part.text);
      }
    }
    return textChunks.join('');
  }
  return response.text ?? '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function createAbortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error && reason.name === 'AbortError') {
    return reason;
  }
  if (isRecord(reason) && reason.name === 'AbortError') {
    const message =
      typeof reason.message === 'string' && reason.message.length > 0
        ? reason.message
        : 'Operation aborted.';
    const error = new Error(message);
    error.name = 'AbortError';
    return error;
  }
  const message =
    reason instanceof Error && reason.message.length > 0
      ? reason.message
      : typeof reason === 'string' && reason.length > 0
        ? reason
        : 'Operation aborted.';
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function redactApiKey(text: string, apiKey: string): string {
  if (!apiKey) {
    return text;
  }
  return text.split(apiKey).join('[REDACTED]');
}

interface SanitizedValueResult {
  value: unknown;
  changed: boolean;
}

function sanitizeUnknownValue(
  value: unknown,
  apiKey: string,
  seen: WeakSet<object>,
): SanitizedValueResult {
  if (!apiKey) {
    return { value, changed: false };
  }

  if (typeof value === 'string') {
    const redacted = redactApiKey(value, apiKey);
    return { value: redacted, changed: redacted !== value };
  }

  if (value instanceof Error) {
    if (seen.has(value)) {
      return { value: '[Circular]', changed: true };
    }
    const sanitized = sanitizeErrorInternal(value, apiKey, seen);
    return { value: sanitized, changed: sanitized !== value };
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return { value: '[Circular]', changed: true };
    }
    seen.add(value);
    try {
      let changed = false;
      const next = value.map((item) => {
        const result = sanitizeUnknownValue(item, apiKey, seen);
        if (result.changed) {
          changed = true;
        }
        return result.value;
      });
      return { value: changed ? next : value, changed };
    } finally {
      seen.delete(value);
    }
  }

  if (isRecord(value)) {
    if (seen.has(value)) {
      return { value: '[Circular]', changed: true };
    }
    const proto: unknown = Object.getPrototypeOf(value);
    const isPlainObject = proto === Object.prototype || proto === null;
    if (!isPlainObject) {
      let stringified = '';
      try {
        stringified = String(value);
      } catch {
        stringified = '';
      }
      if (stringified.includes(apiKey)) {
        return { value: redactApiKey(stringified, apiKey), changed: true };
      }
    }
    seen.add(value);
    try {
      let changed = false;
      const next: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        const sanitizedKey = redactApiKey(key, apiKey);
        const entryResult = sanitizeUnknownValue(entry, apiKey, seen);
        if (sanitizedKey !== key || entryResult.changed) {
          changed = true;
        }
        next[sanitizedKey] = entryResult.value;
      }
      return { value: changed ? next : value, changed };
    } finally {
      seen.delete(value);
    }
  }

  return { value, changed: false };
}

function sanitizeErrorInternal(
  error: Error,
  apiKey: string,
  seen: WeakSet<object>,
): Error {
  seen.add(error);
  try {
    const sanitizedName = redactApiKey(error.name, apiKey);
    const sanitizedMessage = redactApiKey(error.message, apiKey);
    const stackContainsKey =
      Boolean(apiKey) && Boolean(error.stack?.includes(apiKey));

    const hasCause = 'cause' in error && error.cause !== undefined;
    const causeResult = hasCause
      ? sanitizeUnknownValue(error.cause, apiKey, seen)
      : undefined;

    if (
      sanitizedName === error.name &&
      sanitizedMessage === error.message &&
      !stackContainsKey &&
      !causeResult?.changed
    ) {
      return error;
    }

    if (error instanceof DOMException && !hasCause) {
      return new DOMException(sanitizedMessage, sanitizedName);
    }

    const sanitized =
      causeResult !== undefined
        ? new Error(sanitizedMessage, { cause: causeResult.value })
        : new Error(sanitizedMessage);
    sanitized.name = sanitizedName;
    return sanitized;
  } finally {
    seen.delete(error);
  }
}

/**
 * Returns an Error with any occurrence of apiKey redacted from its message,
 * stack, and cause, while preserving AbortError identity (including DOMException).
 */
export function toSanitizedError(error: unknown, apiKey: string): Error {
  const seen = new WeakSet<object>();

  if (error instanceof Error) {
    return sanitizeErrorInternal(error, apiKey, seen);
  }

  if (isRecord(error) && error.name === 'AbortError') {
    const rawMessage =
      typeof error.message === 'string' && error.message.length > 0
        ? error.message
        : 'Operation aborted.';
    const sanitizedMessage = redactApiKey(rawMessage, apiKey);
    const hasCause = 'cause' in error && error.cause !== undefined;
    const causeResult = hasCause
      ? sanitizeUnknownValue(error.cause, apiKey, seen)
      : undefined;
    const sanitized =
      causeResult !== undefined
        ? new Error(sanitizedMessage, { cause: causeResult.value })
        : new Error(sanitizedMessage);
    sanitized.name = 'AbortError';
    return sanitized;
  }

  return new Error(redactApiKey(String(error), apiKey));
}

function extractFunctionCalls(
  response: GeminiGenerateContentResult,
): FunctionCallPart[] {
  return (response.functionCalls ?? [])
    .filter(
      (fc): fc is FunctionCall & { name: string } =>
        typeof fc.name === 'string' && fc.name.length > 0,
    )
    .map((fc) => ({
      type: 'function_call',
      name: fc.name,
      args: fc.args ?? {},
    }));
}

/** Extracts normalized TokenUsage counts from Gemini usageMetadata. */
export function extractTokenUsage(
  response: GeminiGenerateContentResult,
): TokenUsage {
  return {
    promptTokens: response.usageMetadata?.promptTokenCount ?? 0,
    candidatesTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
    totalTokens: response.usageMetadata?.totalTokenCount ?? 0,
  };
}

/**
 * LlmClient adapter backed by the official @google/genai SDK.
 */
export class GeminiLlmClient implements LlmClient {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly client: GeminiModelsClient;

  constructor(options: GeminiLlmClientOptions) {
    if (!options.client && !options.apiKey.trim()) {
      throw new Error('Gemini API key is required.');
    }

    this.apiKey = options.apiKey;
    this.model = options.model;
    this.client =
      options.client ?? new GoogleGenAI({ apiKey: options.apiKey }).models;
  }

  /** Executes a single content-generation turn against the Gemini API. */
  async generate(params: LlmGenerateParams): Promise<LlmResponse> {
    const requestParams: GenerateContentParameters = {
      model: this.model,
      contents: toGeminiContents(params.contents),
      config: {
        systemInstruction: params.systemInstruction,
        tools: toGeminiTools(params.tools),
        ...(params.signal !== undefined ? { abortSignal: params.signal } : {}),
      },
    };

    try {
      if (params.signal?.aborted) {
        throw createAbortError(params.signal);
      }

      if (
        params.onTextDelta !== undefined &&
        typeof this.client.generateContentStream === 'function'
      ) {
        return await this.generateStreaming(
          requestParams,
          params.onTextDelta,
          params.signal,
        );
      }

      const response = await this.client.generateContent(requestParams);

      return {
        text: extractResponseText(response),
        functionCalls: extractFunctionCalls(response),
        usage: extractTokenUsage(response),
      };
    } catch (error: unknown) {
      throw toSanitizedError(error, this.apiKey);
    }
  }

  private async generateStreaming(
    requestParams: GenerateContentParameters,
    onTextDelta: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const generateContentStream = this.client.generateContentStream;
    if (typeof generateContentStream !== 'function') {
      throw new Error('generateContentStream is not available.');
    }

    const stream = await generateContentStream.call(this.client, requestParams);
    const iterator = stream[Symbol.asyncIterator]();

    const textParts: string[] = [];
    const functionCalls: FunctionCallPart[] = [];
    let usage: TokenUsage = {
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
    };

    while (true) {
      if (signal?.aborted) {
        await iterator.return?.();
        throw createAbortError(signal);
      }

      const { value: chunk, done } = await iterator.next();
      if (done) {
        break;
      }

      if (signal?.aborted) {
        await iterator.return?.();
        throw createAbortError(signal);
      }

      const delta = extractResponseText(chunk);
      if (delta.length > 0) {
        textParts.push(delta);
        try {
          onTextDelta(delta);
        } catch (callbackError: unknown) {
          await iterator.return?.();
          throw callbackError;
        }
      }

      const chunkCalls = extractFunctionCalls(chunk);
      if (chunkCalls.length > 0) {
        functionCalls.push(...chunkCalls);
      }

      if (chunk.usageMetadata !== undefined) {
        usage = extractTokenUsage(chunk);
      }
    }

    return {
      text: textParts.join(''),
      functionCalls,
      usage,
    };
  }
}
