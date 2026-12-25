import { z } from "zod";

import { TaskBudgetsSchema } from "./budgets.js";
import { FactoryErrorDataSchema } from "./errors.js";
import { TaskPlanSchema } from "./plan.js";
import { TaskPolicySnapshotSchema } from "./policy.js";
import { IsoTimestampSchema, TaskIdSchema } from "./primitives.js";
import { TaskResultSchema } from "./result.js";
import { WorkspaceSchema } from "./workspace.js";

export const TaskStatusSchema = z.enum([
  "queued",
  "preparing",
  "planning",
  "executing",
  "verifying",
  "reviewing",
  "revising",
  "completed",
  "blocked",
  "failed",
  "cancelled",
]);

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TERMINAL_TASK_STATUSES = [
  "completed",
  "blocked",
  "failed",
  "cancelled",
] as const satisfies readonly TaskStatus[];

export const TaskSchema = z
  .object({
    id: TaskIdSchema,
    objective: z.string().trim().min(1).max(20_000),
    repositoryRoot: z.string().min(1).max(4_096),
    baseRef: z.string().min(1).max(1_024),
    policy: TaskPolicySnapshotSchema,
    status: TaskStatusSchema,
    plan: TaskPlanSchema.nullable(),
    workspace: WorkspaceSchema.nullable(),
    revisionCount: z.number().int().nonnegative(),
    budgets: TaskBudgetsSchema,
    result: TaskResultSchema.nullable(),
    failure: FactoryErrorDataSchema.nullable(),
    cancellationRequestedAt: IsoTimestampSchema.nullable(),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  })
  .strict()
  .superRefine((task, context) => {
    if (task.revisionCount > task.budgets.maxRevisions) {
      context.addIssue({
        code: "custom",
        message: "Revision count exceeds the task budget",
        path: ["revisionCount"],
      });
    }

    if (task.status === "completed" && task.result === null) {
      context.addIssue({
        code: "custom",
        message: "A completed task requires a result",
        path: ["result"],
      });
    }

    if (task.status !== "completed" && task.result !== null) {
      context.addIssue({
        code: "custom",
        message: "Only a completed task may have a final result",
        path: ["result"],
      });
    }

    if (task.status === "failed" && task.failure === null) {
      context.addIssue({
        code: "custom",
        message: "A failed task requires failure data",
        path: ["failure"],
      });
    }
  });

export type Task = z.infer<typeof TaskSchema>;
