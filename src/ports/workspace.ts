import type {
  GitObjectId,
  TaskBudgets,
  TaskId,
  Workspace,
  WorkspaceSnapshot,
} from "../domain/index.js";

import type { OperationContext } from "./system.js";

export interface PrepareWorkspaceInput {
  taskId: TaskId;
  repositoryRoot: string;
  baseRef: string;
  baseSha: GitObjectId;
}

export interface WorkspaceManager {
  resolveBaseSha(
    repositoryRoot: string,
    baseRef: string,
    context: OperationContext,
  ): Promise<GitObjectId>;
  prepare(
    input: PrepareWorkspaceInput,
    context: OperationContext,
  ): Promise<Workspace>;
  captureSnapshot(
    workspace: Workspace,
    budgets: TaskBudgets,
    context: OperationContext,
  ): Promise<WorkspaceSnapshot>;
  remove(workspace: Workspace, context: OperationContext): Promise<void>;
}
