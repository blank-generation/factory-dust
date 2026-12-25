import type {
  TaskId,
  VerificationEvidence,
  Workspace,
  WorkspaceSnapshot,
} from "../domain/index.js";

import type { OperationContext } from "./system.js";

export interface VerificationInput {
  taskId: TaskId;
  workspace: Workspace;
  snapshot: WorkspaceSnapshot;
  commandNames: readonly string[];
}

export interface VerificationRunner {
  run(
    input: VerificationInput,
    context: OperationContext,
  ): Promise<VerificationEvidence>;
}
