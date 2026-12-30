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

function redactApiKey(text: string, apiKey: string): string {
  if (!apiKey) {
    return text;
  }
  return text.split(apiKey).join('[REDACTED]');
}

/** Returns an Error with any occurrence of apiKey redacted from its message/stack. */
export function toSanitizedError(error: unknown, apiKey: string): Error {
  if (error instanceof Error) {
    const sanitizedMessage = redactApiKey(error.message, apiKey);
    const stackContainsKey =
      Boolean(apiKey) && Boolean(error.stack?.includes(apiKey));

    if (sanitizedMessage === error.message && !stackContainsKey) {
      return error;
    }

    const sanitized = new Error(sanitizedMessage);
    sanitized.name = error.name;
    return sanitized;
  }

  return new Error(redactApiKey(String(error), apiKey));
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
    try {
      const response = await this.client.generateContent({
        model: this.model,
        contents: toGeminiContents(params.contents),
        config: {
          systemInstruction: params.systemInstruction,
          tools: toGeminiTools(params.tools),
        },
      });

      const text = extractResponseText(response);
      const functionCalls: FunctionCallPart[] = (response.functionCalls ?? [])
        .filter(
          (fc): fc is FunctionCall & { name: string } =>
            typeof fc.name === 'string' && fc.name.length > 0,
        )
        .map((fc) => ({
          type: 'function_call',
          name: fc.name,
          args: fc.args ?? {},
        }));

      const usage = extractTokenUsage(response);

      return {
        text,
        functionCalls,
        usage,
      };
    } catch (error: unknown) {
      throw toSanitizedError(error, this.apiKey);
    }
  }
}
