import type {
  ReviewResult,
  Task,
  TaskBudgets,
  TaskId,
  TaskPlan,
  TaskPolicySnapshot,
  Workspace,
  ModelUsage,
  AgentRole,
} from "../../domain/index.js";
import type {
  PlannerInput,
  ReviewerInput,
  WorkerInput,
  WorkerRepairInput,
  WorkerResult,
} from "../agents/index.js";
import type {
  OperationContext,
  VerificationRunner,
} from "../../ports/index.js";

export interface AgentRoleBinding {
  provider: string;
  model: string;
}

export interface PlannerPort {
  createPlan(input: PlannerInput): Promise<TaskPlan>;
}

export interface WorkerPort {
  execute(input: WorkerInput): Promise<WorkerResult>;
  repair(input: WorkerRepairInput): Promise<WorkerResult>;
}

export interface ReviewerPort {
  review(input: ReviewerInput): Promise<ReviewResult>;
}

export interface TaskRuntimeRoles {
  planner: AgentRoleBinding;
  worker: AgentRoleBinding;
  reviewer: AgentRoleBinding;
}

/**
 * Policy-bound services for a single task. Built by an injected factory so the
 * application and domain layers never depend on concrete adapters.
 */
export interface TaskRuntime {
  planner: PlannerPort;
  worker: WorkerPort;
  reviewer: ReviewerPort;
  verification: VerificationRunner;
  roles: TaskRuntimeRoles;
  takeUsage?(role: AgentRole): ModelUsage | null;
}

export type TaskRuntimeFactory = (
  task: Task,
) => TaskRuntime | Promise<TaskRuntime>;

export interface RepositoryContextCollector {
  collect(
    workspace: Workspace,
    context: OperationContext,
    task: Task,
  ): Promise<string>;
}

export interface DiffProvider {
  capture(
    workspace: Workspace,
    context: OperationContext,
    task: Task,
  ): Promise<string>;
}

export interface ActiveTaskCancellation {
  register(taskId: TaskId, controller: AbortController): void;
  unregister(taskId: TaskId): void;
  abort(taskId: TaskId): void;
}

export interface TaskConfiguration {
  defaultBudgets: TaskBudgets;
  policyFor(repositoryRoot: string): TaskPolicySnapshot | null;
}
