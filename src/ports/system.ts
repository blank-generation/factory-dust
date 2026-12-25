import type {
  AgentRunId,
  EventId,
  IsoTimestamp,
  TaskId,
  ToolCallId,
  VerificationRunId,
} from "../domain/index.js";

export interface Clock {
  now(): IsoTimestamp;
}

export interface IdGenerator {
  taskId(): TaskId;
  eventId(): EventId;
  agentRunId(): AgentRunId;
  toolCallId(): ToolCallId;
  verificationRunId(): VerificationRunId;
}

export interface OperationContext {
  signal: AbortSignal;
}
