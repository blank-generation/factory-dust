import { z } from "zod";

import { JsonValueSchema } from "./primitives.js";
import { AgentRoleSchema, ModelUsageSchema } from "./runs.js";
import { ModelToolCallSchema, ToolDefinitionSchema } from "./tools.js";

const TextMessageSchema = z
  .object({
    role: z.enum(["system", "user"]),
    content: z.string().max(1_000_000),
  })
  .strict();

const AssistantMessageSchema = z
  .object({
    role: z.literal("assistant"),
    content: z.string().max(1_000_000).nullable(),
    toolCalls: z.array(ModelToolCallSchema).max(100),
  })
  .strict();

const ToolResultMessageSchema = z
  .object({
    role: z.literal("tool"),
    toolCallId: z.string().min(1).max(256),
    content: z.string().max(1_000_000),
  })
  .strict();

export const ModelMessageSchema = z.discriminatedUnion("role", [
  TextMessageSchema,
  AssistantMessageSchema,
  ToolResultMessageSchema,
]);
export type ModelMessage = z.infer<typeof ModelMessageSchema>;

export const StructuredOutputSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    schema: JsonValueSchema,
  })
  .strict();
export type StructuredOutput = z.infer<typeof StructuredOutputSchema>;

export const ProviderCapabilitiesSchema = z
  .object({
    structuredOutput: z.enum(["json_schema", "json_object"]),
    reasoningEffort: z.boolean(),
    maxTokensField: z.enum(["max_completion_tokens", "max_tokens"]),
  })
  .strict();
export type ProviderCapabilities = z.infer<typeof ProviderCapabilitiesSchema>;

export const DEFAULT_PROVIDER_CAPABILITIES: ProviderCapabilities = {
  structuredOutput: "json_schema",
  reasoningEffort: true,
  maxTokensField: "max_completion_tokens",
};

export const ModelRequestSchema = z
  .object({
    role: AgentRoleSchema,
    model: z.string().min(1).max(255),
    messages: z.array(ModelMessageSchema).min(1).max(1_000),
    tools: z.array(ToolDefinitionSchema).max(100),
    structuredOutput: StructuredOutputSchema.nullable(),
    temperature: z.number().min(0).max(2),
    maxOutputTokens: z.number().int().min(1).max(1_000_000),
    reasoning: z.enum(["disabled", "enabled"]),
  })
  .strict();
export type ModelRequest = z.infer<typeof ModelRequestSchema>;

export const ModelFinishReasonSchema = z.enum([
  "stop",
  "tool_calls",
  "length",
  "content_filter",
  "refusal",
  "error",
  "unknown",
]);
export type ModelFinishReason = z.infer<typeof ModelFinishReasonSchema>;

export const ModelResponseSchema = z
  .object({
    providerRequestId: z.string().max(512).nullable(),
    model: z.string().min(1).max(255),
    content: z.string().max(1_000_000).nullable(),
    toolCalls: z.array(ModelToolCallSchema).max(100),
    finishReason: ModelFinishReasonSchema,
    usage: ModelUsageSchema.nullable(),
    raw: JsonValueSchema.nullable(),
  })
  .strict()
  .superRefine((response, context) => {
    if (
      response.finishReason === "tool_calls" &&
      response.toolCalls.length === 0
    ) {
      context.addIssue({
        code: "custom",
        message: "A tool_calls finish reason requires at least one tool call",
        path: ["toolCalls"],
      });
    }
  });
export type ModelResponse = z.infer<typeof ModelResponseSchema>;
