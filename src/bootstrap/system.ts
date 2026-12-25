import { randomUUID } from "node:crypto";
import {
  AgentRunIdSchema,
  EventIdSchema,
  TaskIdSchema,
  ToolCallIdSchema,
  VerificationRunIdSchema,
} from "../domain/index.js";
import type { Clock, IdGenerator } from "../ports/index.js";

export const systemClock: Clock = { now: () => new Date().toISOString() };
export const systemIds: IdGenerator = {
  taskId: () => TaskIdSchema.parse(`task_${randomUUID()}`),
  eventId: () => EventIdSchema.parse(`event_${randomUUID()}`),
  agentRunId: () => AgentRunIdSchema.parse(`run_${randomUUID()}`),
  toolCallId: () => ToolCallIdSchema.parse(`tool_${randomUUID()}`),
  verificationRunId: () =>
    VerificationRunIdSchema.parse(`verification_${randomUUID()}`),
};
