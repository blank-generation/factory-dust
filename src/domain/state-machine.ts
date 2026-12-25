import { FactoryError } from "./errors.js";
import {
  TERMINAL_TASK_STATUSES,
  TaskStatusSchema,
  type TaskStatus,
} from "./task.js";

export const TASK_TRANSITIONS = {
  queued: ["preparing", "cancelled", "failed"],
  preparing: ["planning", "blocked", "cancelled", "failed"],
  planning: ["executing", "blocked", "cancelled", "failed"],
  executing: ["verifying", "blocked", "cancelled", "failed"],
  verifying: ["reviewing", "revising", "blocked", "cancelled", "failed"],
  reviewing: ["completed", "revising", "blocked", "cancelled", "failed"],
  revising: ["verifying", "blocked", "cancelled", "failed"],
  completed: [],
  blocked: [],
  failed: [],
  cancelled: [],
} as const satisfies Record<TaskStatus, readonly TaskStatus[]>;

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return (TERMINAL_TASK_STATUSES as readonly TaskStatus[]).includes(status);
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return (TASK_TRANSITIONS[from] as readonly TaskStatus[]).includes(to);
}

export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  TaskStatusSchema.parse(from);
  TaskStatusSchema.parse(to);

  if (!canTransitionTask(from, to)) {
    throw new FactoryError({
      code: "invalid_transition",
      message: `Task cannot transition from ${from} to ${to}`,
      retryable: false,
      details: { from, to },
    });
  }
}
