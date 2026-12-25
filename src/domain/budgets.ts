import { z } from "zod";

export const TaskBudgetsSchema = z
  .object({
    maxRevisions: z.number().int().min(0).max(10),
    maxModelTurnsPerRole: z.number().int().min(1).max(100),
    maxToolCallsPerTurn: z.number().int().min(1).max(100),
    modelTimeoutMs: z.number().int().min(1_000).max(3_600_000),
    toolTimeoutMs: z.number().int().min(1_000).max(3_600_000),
    taskTimeoutMs: z.number().int().min(1_000).max(86_400_000),
    maxFileBytes: z.number().int().min(1).max(100_000_000),
    maxOutputBytes: z.number().int().min(1).max(100_000_000),
    maxDiffBytes: z.number().int().min(1).max(100_000_000),
  })
  .strict();

export type TaskBudgets = z.infer<typeof TaskBudgetsSchema>;

export const DEFAULT_TASK_BUDGETS = TaskBudgetsSchema.parse({
  maxRevisions: 3,
  maxModelTurnsPerRole: 20,
  maxToolCallsPerTurn: 20,
  modelTimeoutMs: 120_000,
  toolTimeoutMs: 120_000,
  taskTimeoutMs: 1_800_000,
  maxFileBytes: 1_000_000,
  maxOutputBytes: 1_000_000,
  maxDiffBytes: 2_000_000,
});
