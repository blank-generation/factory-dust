import { z } from "zod";

import {
  AgentRunIdSchema,
  EventIdSchema,
  IsoTimestampSchema,
  JsonValueSchema,
  TaskIdSchema,
} from "./primitives.js";

export const FactoryEventTypeSchema = z.enum([
  "task.created",
  "task.claimed",
  "task.cancel_requested",
  "task.cancelled",
  "task.completed",
  "task.blocked",
  "task.failed",
  "task.recovered",
  "task.resumed",
  "workspace.prepared",
  "plan.created",
  "agent.started",
  "agent.completed",
  "agent.failed",
  "tool.requested",
  "tool.completed",
  "tool.failed",
  "verification.started",
  "verification.completed",
  "review.started",
  "review.completed",
  "task.revision_requested",
]);

export type FactoryEventType = z.infer<typeof FactoryEventTypeSchema>;

export const FactoryEventActorSchema = z.enum([
  "system",
  "operator",
  "planner",
  "worker",
  "reviewer",
]);

export type FactoryEventActor = z.infer<typeof FactoryEventActorSchema>;

const EventFieldsSchema = z
  .object({
    id: EventIdSchema,
    taskId: TaskIdSchema,
    type: FactoryEventTypeSchema,
    actor: FactoryEventActorSchema,
    agentRunId: AgentRunIdSchema.nullable(),
    revision: z.number().int().nonnegative(),
    occurredAt: IsoTimestampSchema,
    payload: JsonValueSchema.nullable(),
  })
  .strict();

export const NewFactoryEventSchema = EventFieldsSchema;
export type NewFactoryEvent = z.infer<typeof NewFactoryEventSchema>;

export const FactoryEventSchema = EventFieldsSchema.extend({
  sequence: z.number().int().positive(),
}).strict();

export type FactoryEvent = z.infer<typeof FactoryEventSchema>;
