import OpenAI, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from "openai";
import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";
import { z } from "zod";

import {
  DEFAULT_PROVIDER_CAPABILITIES,
  FactoryError,
  JsonValueSchema,
  ModelRequestSchema,
  ModelResponseSchema,
  ModelToolCallSchema,
  ProviderCapabilitiesSchema,
  ToolNameSchema,
  type JsonValue,
  type ModelRequest,
  type ModelResponse,
  type ProviderCapabilities,
} from "../../domain/index.js";
import type { ModelProvider } from "../../ports/models.js";
import type { OperationContext } from "../../ports/system.js";

const ProviderConfigSchema = z
  .object({
    apiKey: z.string().min(1),
    baseUrl: z.url(),
    timeoutMs: z.number().int().positive().optional(),
    maxRetries: z.number().int().nonnegative().optional(),
    capabilities: ProviderCapabilitiesSchema.optional(),
  })
  .strict();

const ProviderToolCallSchema = z
  .object({
    id: z.string().min(1).max(256),
    type: z.literal("function"),
    function: z
      .object({
        name: ToolNameSchema,
        arguments: z.string().max(1_000_000),
      })
      .strict(),
  })
  .strict();

const ProviderResponseSchema = z
  .object({
    id: z.string().min(1).max(512),
    model: z.string().min(1).max(255),
    choices: z
      .array(
        z
          .object({
            finish_reason: z.string(),
            message: z
              .object({
                role: z.literal("assistant"),
                content: z.string().max(1_000_000).nullable(),
                refusal: z.string().max(1_000_000).nullable().optional(),
                reasoning_content: z
                  .string()
                  .max(1_000_000)
                  .nullable()
                  .optional(),
                tool_calls: z.array(ProviderToolCallSchema).max(100).optional(),
              })
              .loose(),
          })
          .loose(),
      )
      .length(1),
    usage: z
      .object({
        prompt_tokens: z.number().int().nonnegative(),
        completion_tokens: z.number().int().nonnegative(),
        completion_tokens_details: z
          .object({
            reasoning_tokens: z.number().int().nonnegative().optional(),
          })
          .loose()
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

const ApiErrorMetadataSchema = z.object({
  status: z.number().int().optional(),
  requestID: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
});

export interface OpenAIProviderConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  maxRetries?: number;
  capabilities?: ProviderCapabilities;
}

export interface ChatCompletionsTransport {
  create(
    request: ChatCompletionCreateParamsNonStreaming,
    options: { signal: AbortSignal },
  ): PromiseLike<unknown>;
}

function malformedOutput(
  message: string,
  details: JsonValue = null,
): FactoryError {
  return new FactoryError({
    code: "malformed_model_output",
    message,
    retryable: false,
    details,
  });
}

function mapMessages(
  messages: ModelRequest["messages"],
): ChatCompletionCreateParamsNonStreaming["messages"] {
  return messages.map((message) => {
    if (message.role === "assistant") {
      return {
        role: "assistant" as const,
        content: message.content,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: "function" as const,
          function: { name: call.name, arguments: call.argumentsJson },
        })),
      };
    }

    if (message.role === "tool") {
      return {
        role: "tool" as const,
        tool_call_id: message.toolCallId,
        content: message.content,
      };
    }

    return { role: message.role, content: message.content };
  });
}

function jsonSchemaObject(
  value: JsonValue,
  description: string,
): Record<string, unknown> {
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw new FactoryError({
      code: "invalid_input",
      message: `${description} must be a JSON object`,
      retryable: false,
      details: null,
    });
  }
  return value;
}

function jsonOnlyInstruction(schema: JsonValue): string {
  return [
    "Respond with a single JSON object only. Do not include prose or Markdown.",
    "It must conform to this JSON Schema:",
    JSON.stringify(schema),
  ].join("\n");
}

function mapRequest(
  request: ModelRequest,
  capabilities: ProviderCapabilities,
): ChatCompletionCreateParamsNonStreaming {
  const strict = capabilities.structuredOutput === "json_schema";
  const messages = mapMessages(request.messages);
  if (!strict && request.structuredOutput !== null) {
    messages.push({
      role: "system",
      content: jsonOnlyInstruction(request.structuredOutput.schema),
    });
  }

  return {
    model: request.model,
    messages,
    temperature: request.temperature,
    [capabilities.maxTokensField]: request.maxOutputTokens,
    ...(capabilities.reasoningEffort
      ? {
          reasoning_effort:
            request.reasoning === "disabled" ? "none" : "medium",
        }
      : {}),
    ...(request.tools.length === 0
      ? {}
      : {
          tools: request.tools.map((tool) => ({
            type: "function" as const,
            function: {
              name: tool.name,
              description: tool.description,
              parameters: jsonSchemaObject(
                tool.inputSchema,
                `Input schema for tool ${tool.name}`,
              ),
              ...(strict ? { strict: true } : {}),
            },
          })),
        }),
    ...(request.structuredOutput === null
      ? {}
      : {
          response_format: strict
            ? {
                type: "json_schema" as const,
                json_schema: {
                  name: request.structuredOutput.name,
                  schema: jsonSchemaObject(
                    request.structuredOutput.schema,
                    "Structured output schema",
                  ),
                  strict: true,
                },
              }
            : { type: "json_object" as const },
        }),
  };
}

function parseToolArguments(argumentsJson: string, index: number): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch (cause) {
    throw malformedOutput("Model returned invalid JSON tool arguments", {
      toolCallIndex: index,
      cause: cause instanceof Error ? cause.message : "JSON parse failed",
    });
  }

  if (!JsonValueSchema.safeParse(parsed).success) {
    throw malformedOutput("Model returned non-JSON tool arguments", {
      toolCallIndex: index,
    });
  }
}

function normalizeResponse(value: unknown): ModelResponse {
  const rawResult = JsonValueSchema.safeParse(value);
  const providerResult = ProviderResponseSchema.safeParse(value);

  if (!rawResult.success || !providerResult.success) {
    const issues = !providerResult.success
      ? providerResult.error.issues
      : !rawResult.success
        ? rawResult.error.issues
        : [];
    throw malformedOutput(
      "Provider returned an invalid Chat Completions response",
      issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    );
  }

  const providerResponse = providerResult.data;
  const choice = providerResponse.choices[0];
  if (choice === undefined) {
    throw malformedOutput("Provider returned no completion choice");
  }

  const toolCalls = (choice.message.tool_calls ?? []).map((call, index) => {
    parseToolArguments(call.function.arguments, index);
    return ModelToolCallSchema.parse({
      id: call.id,
      name: call.function.name,
      argumentsJson: call.function.arguments,
    });
  });

  const refusal = choice.message.refusal;
  const normalizedContent =
    choice.message.content ??
    (refusal !== undefined && refusal !== null && refusal.trim() !== ""
      ? refusal
      : null);
  let finishReason: ModelResponse["finishReason"];
  if (refusal !== undefined && refusal !== null && refusal.trim() !== "") {
    finishReason = "refusal";
  } else {
    const finishReasons: Record<string, ModelResponse["finishReason"]> = {
      stop: "stop",
      tool_calls: "tool_calls",
      length: "length",
      content_filter: "content_filter",
    };
    finishReason = finishReasons[choice.finish_reason] ?? "unknown";
  }

  if (finishReason === "stop" && !normalizedContent?.trim()) {
    throw malformedOutput("Model returned empty content for a normal stop");
  }
  if (finishReason === "tool_calls" && toolCalls.length === 0) {
    throw malformedOutput(
      "Model reported tool_calls without a valid tool call",
    );
  }
  if (finishReason !== "tool_calls" && toolCalls.length > 0) {
    throw malformedOutput(
      "Model returned tool calls with an inconsistent finish reason",
    );
  }

  const usage = providerResponse.usage;
  return ModelResponseSchema.parse({
    providerRequestId: providerResponse.id,
    model: providerResponse.model,
    content: normalizedContent,
    toolCalls,
    finishReason,
    usage:
      usage === undefined
        ? null
        : {
            inputTokens: usage.prompt_tokens,
            outputTokens: usage.completion_tokens,
            reasoningTokens:
              usage.completion_tokens_details?.reasoning_tokens ?? 0,
          },
    raw: rawResult.data,
  });
}

function errorDetails(error: unknown): JsonValue {
  const metadata = ApiErrorMetadataSchema.parse(error);
  const details: Record<string, JsonValue> = {};
  if (metadata.status !== undefined) details.status = metadata.status;
  if (metadata.requestID !== undefined && metadata.requestID !== null) {
    details.requestId = metadata.requestID;
  }
  if (metadata.code !== undefined && metadata.code !== null) {
    details.providerCode = metadata.code;
  }
  return details;
}

function normalizeError(error: unknown, signal: AbortSignal): FactoryError {
  if (error instanceof FactoryError) return error;

  if (
    signal.aborted ||
    error instanceof APIUserAbortError ||
    (error instanceof Error && error.name === "AbortError")
  ) {
    return new FactoryError(
      {
        code: "cancelled",
        message: "Model request was cancelled",
        retryable: false,
        details: null,
      },
      error instanceof Error ? { cause: error } : undefined,
    );
  }

  if (
    error instanceof APIConnectionTimeoutError ||
    (error instanceof Error && error.name === "TimeoutError")
  ) {
    return new FactoryError(
      {
        code: "timeout",
        message: "Model provider request timed out",
        retryable: true,
        details: null,
      },
      error instanceof Error ? { cause: error } : undefined,
    );
  }

  if (error instanceof APIConnectionError) {
    return new FactoryError(
      {
        code: "provider_error",
        message: "Unable to connect to model provider",
        retryable: true,
        details: null,
      },
      { cause: error },
    );
  }

  if (error instanceof APIError) {
    const metadata = ApiErrorMetadataSchema.parse(error);
    const status = metadata.status;
    return new FactoryError(
      {
        code: "provider_error",
        message: "Model provider rejected the request",
        retryable:
          status === undefined ||
          status === 408 ||
          status === 409 ||
          status === 429 ||
          status >= 500,
        details: errorDetails(error),
      },
      { cause: error },
    );
  }

  return new FactoryError(
    {
      code: "provider_error",
      message: "Model provider request failed",
      retryable: false,
      details: null,
    },
    error instanceof Error ? { cause: error } : undefined,
  );
}

export class OpenAIChatCompletionsProvider implements ModelProvider {
  readonly #capabilities: ProviderCapabilities;

  constructor(
    private readonly transport: ChatCompletionsTransport,
    capabilities: ProviderCapabilities = DEFAULT_PROVIDER_CAPABILITIES,
  ) {
    this.#capabilities = ProviderCapabilitiesSchema.parse(capabilities);
  }

  async generate(
    request: ModelRequest,
    context: OperationContext,
  ): Promise<ModelResponse> {
    const parsedRequest = ModelRequestSchema.safeParse(request);
    if (!parsedRequest.success) {
      throw new FactoryError({
        code: "invalid_input",
        message: "Invalid model request",
        retryable: false,
        details: parsedRequest.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      });
    }

    if (context.signal.aborted) {
      throw normalizeError(
        new DOMException("Aborted", "AbortError"),
        context.signal,
      );
    }

    try {
      const response = await this.transport.create(
        mapRequest(parsedRequest.data, this.#capabilities),
        {
          signal: context.signal,
        },
      );
      return normalizeResponse(response);
    } catch (error) {
      throw normalizeError(error, context.signal);
    }
  }
}

function createClient(config: OpenAIProviderConfig): OpenAI {
  const parsed = ProviderConfigSchema.parse(config);
  return new OpenAI({
    apiKey: parsed.apiKey,
    baseURL: parsed.baseUrl,
    ...(parsed.timeoutMs === undefined ? {} : { timeout: parsed.timeoutMs }),
    ...(parsed.maxRetries === undefined
      ? {}
      : { maxRetries: parsed.maxRetries }),
  });
}

export function createOpenAIProvider(
  config: OpenAIProviderConfig,
): OpenAIChatCompletionsProvider {
  return new OpenAIChatCompletionsProvider(
    createClient(config).chat.completions,
    config.capabilities,
  );
}

export function createOpenAICompatibleProvider(
  config: OpenAIProviderConfig,
): OpenAIChatCompletionsProvider {
  return new OpenAIChatCompletionsProvider(
    createClient(config).chat.completions,
    config.capabilities,
  );
}
