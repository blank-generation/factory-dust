import { z } from "zod";

import {
  FactoryErrorDataSchema,
  FactoryEventSchema,
  TaskBudgetsSchema,
  TaskIdSchema,
  TaskSchema,
} from "../domain/index.js";

export const CreateTaskRequestSchema = z
  .object({
    objective: z.string().trim().min(1).max(20_000),
    repositoryRoot: z.string().trim().min(1).max(4_096),
    baseRef: z.string().trim().min(1).max(1_024).default("HEAD"),
    budgets: TaskBudgetsSchema.optional(),
  })
  .strict();

export const TaskParamsSchema = z.object({ id: TaskIdSchema }).strict();
const IntegerQuerySchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .transform(Number)
  .pipe(z.number().int().nonnegative());

export const EventQuerySchema = z
  .object({
    afterSequence: IntegerQuerySchema.optional(),
    limit: IntegerQuerySchema.pipe(
      z.number().int().min(1).max(1_000),
    ).optional(),
  })
  .strict()
  .transform((query) => ({
    afterSequence: query.afterSequence ?? null,
    limit: query.limit ?? 100,
  }));

const LimitQuerySchema = IntegerQuerySchema.pipe(
  z.number().int().min(1).max(200),
).optional();

export const ListTasksQuerySchema = z
  .object({ limit: LimitQuerySchema })
  .strict()
  .transform((query) => ({ limit: query.limit ?? 50 }));

export const RepositoryOptionSchema = z
  .object({
    root: z.string().min(1).max(4_096),
    allowedTools: z.array(z.string().min(1).max(64)).max(100),
    verificationCommands: z.array(z.string().min(1).max(64)).max(20),
  })
  .strict();
export type RepositoryOption = z.infer<typeof RepositoryOptionSchema>;
export const RepositoryListResponseSchema = z
  .object({ repositories: z.array(RepositoryOptionSchema).max(1_000) })
  .strict();
export const TaskListResponseSchema = z
  .object({ tasks: z.array(TaskSchema).max(200) })
  .strict();

export const EmptyQuerySchema = z.object({}).strict();
export const CancelTaskRequestSchema = z.object({}).strict().optional();
export const TaskResponseSchema = TaskSchema;
export const EventPageResponseSchema = z
  .object({
    events: z.array(FactoryEventSchema).max(1_000),
    nextSequence: z.number().int().positive().nullable(),
  })
  .strict();
export const ApiErrorResponseSchema = z
  .object({
    error: FactoryErrorDataSchema,
  })
  .strict();

export type CreateTaskRequest = z.input<typeof CreateTaskRequestSchema>;
export type TaskResponse = z.infer<typeof TaskResponseSchema>;
export type EventPageResponse = z.infer<typeof EventPageResponseSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
