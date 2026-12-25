import { z } from "zod";

import { FactoryErrorDataSchema } from "./errors.js";
import {
  AgentRunIdSchema,
  IsoTimestampSchema,
  JsonValueSchema,
  TaskIdSchema,
  ToolCallIdSchema,
} from "./primitives.js";
import { ToolNameSchema } from "./tools.js";
import { VerificationEvidenceSchema } from "./verification.js";

export const AgentRoleSchema = z.enum(["planner", "worker", "reviewer"]);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const RunStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ModelUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    reasoningTokens: z.number().int().nonnegative(),
  })
  .strict();
export type ModelUsage = z.infer<typeof ModelUsageSchema>;

export const AgentRunSchema = z
  .object({
    id: AgentRunIdSchema,
    taskId: TaskIdSchema,
    role: AgentRoleSchema,
    provider: z.string().min(1).max(255),
    model: z.string().min(1).max(255),
    status: RunStatusSchema,
    revision: z.number().int().nonnegative(),
    input: JsonValueSchema,
    output: JsonValueSchema.nullable(),
    usage: ModelUsageSchema.nullable(),
    error: FactoryErrorDataSchema.nullable(),
    startedAt: IsoTimestampSchema,
    completedAt: IsoTimestampSchema.nullable(),
  })
  .strict();
export type AgentRun = z.infer<typeof AgentRunSchema>;

export const ToolCallRecordSchema = z
  .object({
    id: ToolCallIdSchema,
    taskId: TaskIdSchema,
    agentRunId: AgentRunIdSchema,
    tool: ToolNameSchema,
    status: RunStatusSchema,
    input: JsonValueSchema,
    output: JsonValueSchema.nullable(),
    error: FactoryErrorDataSchema.nullable(),
    startedAt: IsoTimestampSchema,
    completedAt: IsoTimestampSchema.nullable(),
  })
  .strict();
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

export const VerificationRunRecordSchema = z
  .object({
    taskId: TaskIdSchema,
    revision: z.number().int().nonnegative(),
    evidence: VerificationEvidenceSchema,
  })
  .strict();
export type VerificationRunRecord = z.infer<typeof VerificationRunRecordSchema>;
