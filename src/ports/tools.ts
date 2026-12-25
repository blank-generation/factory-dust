import type {
  AgentRunId,
  JsonValue,
  ModelToolCall,
  TaskId,
  ToolDefinition,
  ToolExecutionResult,
  ToolName,
  Workspace,
} from "../domain/index.js";

import type { OperationContext } from "./system.js";

export interface ToolExecutionContext extends OperationContext {
  taskId: TaskId;
  agentRunId: AgentRunId;
  workspace: Workspace;
  allowedTools: ReadonlySet<ToolName>;
}

export interface ToolRegistry {
  definitions(names: ReadonlySet<ToolName>): ToolDefinition[];
  execute(
    call: ModelToolCall,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult>;
  validateInput(name: ToolName, input: JsonValue): JsonValue;
}
