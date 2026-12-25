import { z } from "zod";

import { JsonValueSchema } from "./primitives.js";

export const ToolNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export type ToolName = z.infer<typeof ToolNameSchema>;

export const ToolDefinitionSchema = z
  .object({
    name: ToolNameSchema,
    description: z.string().trim().min(1).max(2_000),
    inputSchema: JsonValueSchema,
  })
  .strict();

export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

export const ModelToolCallSchema = z
  .object({
    id: z.string().min(1).max(256),
    name: ToolNameSchema,
    argumentsJson: z.string().max(1_000_000),
  })
  .strict();

export type ModelToolCall = z.infer<typeof ModelToolCallSchema>;

export const ToolExecutionResultSchema = z
  .object({
    output: JsonValueSchema,
    truncated: z.boolean(),
  })
  .strict();

export type ToolExecutionResult = z.infer<typeof ToolExecutionResultSchema>;
