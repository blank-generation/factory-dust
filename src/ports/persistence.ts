import type {
  AgentRole,
  AgentRun,
  FactoryErrorData,
  FactoryEvent,
  IsoTimestamp,
  ModelUsage,
  NewFactoryEvent,
  Task,
  TaskId,
  TaskPlan,
  TaskResult,
  TaskStatus,
  ToolCallRecord,
  VerificationRunRecord,
  Workspace,
} from "../domain/index.js";

export interface TaskMutation {
  plan?: TaskPlan | null;
  workspace?: Workspace | null;
  revisionCount?: number;
  result?: TaskResult | null;
  failure?: FactoryErrorData | null;
  cancellationRequestedAt?: IsoTimestamp | null;
}

export interface TaskTransition {
  taskId: TaskId;
  expectedStatus: TaskStatus;
  nextStatus: TaskStatus;
  updatedAt: IsoTimestamp;
  mutation: TaskMutation;
  event: NewFactoryEvent;
}

export interface TaskCancellationRequest {
  taskId: TaskId;
  requestedAt: IsoTimestamp;
  event: NewFactoryEvent;
}

export interface EventPage {
  events: FactoryEvent[];
  nextSequence: number | null;
}

export interface TaskRepository {
  create(task: Task, event: NewFactoryEvent): Promise<void>;
  findById(id: TaskId): Promise<Task | null>;
  findNextQueued(): Promise<Task | null>;
  findByStatuses(statuses: readonly TaskStatus[]): Promise<Task[]>;
  listRecent(limit: number): Promise<Task[]>;
  requestCancellation(input: TaskCancellationRequest): Promise<Task>;
  transition(input: TaskTransition): Promise<Task>;
}

export interface EventRepository {
  append(event: NewFactoryEvent): Promise<FactoryEvent>;
  listForTask(
    taskId: TaskId,
    afterSequence: number | null,
    limit: number,
  ): Promise<EventPage>;
}

export interface AgentRunUpdate {
  status: AgentRun["status"];
  output: AgentRun["output"];
  usage: ModelUsage | null;
  error: FactoryErrorData | null;
  completedAt: IsoTimestamp | null;
}

export interface ToolCallUpdate {
  status: ToolCallRecord["status"];
  output: ToolCallRecord["output"];
  error: FactoryErrorData | null;
  completedAt: IsoTimestamp | null;
}

export interface InterruptedRunCounts {
  agentRuns: number;
  toolCalls: number;
}

export interface RunRepository {
  createAgentRun(run: AgentRun): Promise<void>;
  updateAgentRun(id: AgentRun["id"], update: AgentRunUpdate): Promise<void>;
  createToolCall(call: ToolCallRecord): Promise<void>;
  updateToolCall(
    id: ToolCallRecord["id"],
    update: ToolCallUpdate,
  ): Promise<void>;
  saveVerificationRun(run: VerificationRunRecord): Promise<void>;
  findLatestAgentRun(
    taskId: TaskId,
    role: AgentRole,
    revision: number,
  ): Promise<AgentRun | null>;
  findVerificationRun(
    taskId: TaskId,
    revision: number,
  ): Promise<VerificationRunRecord | null>;
  /** Marks every running agent run and tool call of a task as failed. */
  interruptRunning(
    taskId: TaskId,
    completedAt: IsoTimestamp,
    error: FactoryErrorData,
  ): Promise<InterruptedRunCounts>;
}
