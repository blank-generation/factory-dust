import {
  AgentRunIdSchema,
  EventIdSchema,
  FactoryError,
  FactoryEventSchema,
  GitObjectIdSchema,
  NewFactoryEventSchema,
  TaskIdSchema,
  TaskSchema,
  ToolCallIdSchema,
  VerificationEvidenceSchema,
  VerificationRunIdSchema,
  WorkspaceSchema,
  WorkspaceSnapshotSchema,
  assertTaskTransition,
  isTerminalTaskStatus,
  type AgentRole,
  type AgentRun,
  type AgentRunId,
  type EventId,
  type FactoryErrorData,
  type FactoryEvent,
  type GitObjectId,
  type IsoTimestamp,
  type NewFactoryEvent,
  type Task,
  type TaskBudgets,
  type TaskId,
  type TaskStatus,
  type ToolCallId,
  type ToolCallRecord,
  type VerificationEvidence,
  type VerificationRunId,
  type VerificationRunRecord,
  type Workspace,
  type WorkspaceSnapshot,
} from "../../src/domain/index.js";
import type {
  AgentRunUpdate,
  Clock,
  EventPage,
  EventRepository,
  IdGenerator,
  InterruptedRunCounts,
  RunRepository,
  TaskCancellationRequest,
  TaskRepository,
  TaskTransition,
  ToolCallUpdate,
  VerificationInput,
  VerificationRunner,
  WorkspaceManager,
} from "../../src/ports/index.js";

export const NOW = "2026-09-27T10:00:00.000Z";
export const HASH_A = "a".repeat(64);
export const HASH_B = "b".repeat(64);
export const BASE_SHA = "c".repeat(40);

export class FakeClock implements Clock {
  constructor(public value: IsoTimestamp = NOW) {}
  now(): IsoTimestamp {
    return this.value;
  }
}

export class FakeIds implements IdGenerator {
  #value = 0;
  #next(prefix: string): string {
    this.#value += 1;
    return `${prefix}_${String(this.#value).padStart(4, "0")}`;
  }
  taskId(): TaskId {
    return TaskIdSchema.parse(this.#next("task"));
  }
  eventId(): EventId {
    return EventIdSchema.parse(this.#next("event"));
  }
  agentRunId(): AgentRunId {
    return AgentRunIdSchema.parse(this.#next("run"));
  }
  toolCallId(): ToolCallId {
    return ToolCallIdSchema.parse(this.#next("tool"));
  }
  verificationRunId(): VerificationRunId {
    return VerificationRunIdSchema.parse(this.#next("verification"));
  }
}

export class MemoryStore
  implements TaskRepository, EventRepository, RunRepository
{
  readonly tasks = new Map<TaskId, Task>();
  readonly events = new Map<TaskId, FactoryEvent[]>();
  readonly agentRuns: AgentRun[] = [];
  readonly toolCalls: ToolCallRecord[] = [];
  readonly verificationRuns: VerificationRunRecord[] = [];

  async create(task: Task, event: NewFactoryEvent): Promise<void> {
    await Promise.resolve();
    this.tasks.set(task.id, TaskSchema.parse(task));
    this.appendRaw(event);
  }

  async findById(id: TaskId): Promise<Task | null> {
    await Promise.resolve();
    return this.tasks.get(id) ?? null;
  }

  async findNextQueued(): Promise<Task | null> {
    await Promise.resolve();
    return (
      [...this.tasks.values()]
        .filter((task) => task.status === "queued")
        .sort((a, b) =>
          a.createdAt === b.createdAt
            ? a.id.localeCompare(b.id)
            : a.createdAt.localeCompare(b.createdAt),
        )[0] ?? null
    );
  }

  async findByStatuses(statuses: readonly TaskStatus[]): Promise<Task[]> {
    await Promise.resolve();
    return [...this.tasks.values()].filter((task) =>
      statuses.includes(task.status),
    );
  }

  async listRecent(limit: number): Promise<Task[]> {
    await Promise.resolve();
    return [...this.tasks.values()]
      .sort((a, b) =>
        a.createdAt === b.createdAt
          ? b.id.localeCompare(a.id)
          : b.createdAt.localeCompare(a.createdAt),
      )
      .slice(0, limit);
  }

  async requestCancellation(input: TaskCancellationRequest): Promise<Task> {
    await Promise.resolve();
    const task = this.tasks.get(input.taskId);
    if (task === undefined) throw this.notFound(input.taskId);
    if (isTerminalTaskStatus(task.status)) {
      throw new FactoryError({
        code: "conflict",
        message: "Terminal task",
        retryable: false,
        details: null,
      });
    }
    if (task.cancellationRequestedAt !== null) return task;
    const next = TaskSchema.parse({
      ...task,
      cancellationRequestedAt: input.requestedAt,
      updatedAt: input.requestedAt,
    });
    this.tasks.set(task.id, next);
    this.appendRaw(input.event);
    return next;
  }

  async transition(input: TaskTransition): Promise<Task> {
    await Promise.resolve();
    const task = this.tasks.get(input.taskId);
    if (task === undefined) throw this.notFound(input.taskId);
    if (task.status !== input.expectedStatus) {
      throw new FactoryError({
        code: "conflict",
        message: "Stale status",
        retryable: false,
        details: null,
      });
    }
    assertTaskTransition(task.status, input.nextStatus);
    const next = TaskSchema.parse({
      ...task,
      ...input.mutation,
      status: input.nextStatus,
      updatedAt: input.updatedAt,
    });
    this.tasks.set(task.id, next);
    this.appendRaw(input.event);
    return next;
  }

  async append(event: NewFactoryEvent): Promise<FactoryEvent> {
    await Promise.resolve();
    return this.appendRaw(event);
  }

  async listForTask(
    taskId: TaskId,
    afterSequence: number | null,
    limit: number,
  ): Promise<EventPage> {
    await Promise.resolve();
    const all = (this.events.get(taskId) ?? []).filter(
      (event) => event.sequence > (afterSequence ?? 0),
    );
    return {
      events: all.slice(0, limit),
      nextSequence:
        all.length > limit ? (all[limit - 1]?.sequence ?? null) : null,
    };
  }

  async createAgentRun(run: AgentRun): Promise<void> {
    await Promise.resolve();
    this.agentRuns.push(run);
  }

  async updateAgentRun(id: AgentRunId, update: AgentRunUpdate): Promise<void> {
    await Promise.resolve();
    const index = this.agentRuns.findIndex((run) => run.id === id);
    const existing = this.agentRuns[index];
    if (existing !== undefined)
      this.agentRuns[index] = { ...existing, ...update };
  }

  async createToolCall(call: ToolCallRecord): Promise<void> {
    await Promise.resolve();
    this.toolCalls.push(call);
  }

  async updateToolCall(
    id: ToolCallRecord["id"],
    update: ToolCallUpdate,
  ): Promise<void> {
    await Promise.resolve();
    const index = this.toolCalls.findIndex((call) => call.id === id);
    const existing = this.toolCalls[index];
    if (existing !== undefined)
      this.toolCalls[index] = { ...existing, ...update };
  }

  async saveVerificationRun(run: VerificationRunRecord): Promise<void> {
    await Promise.resolve();
    this.verificationRuns.push(run);
  }

  async findLatestAgentRun(
    taskId: TaskId,
    role: AgentRole,
    revision: number,
  ): Promise<AgentRun | null> {
    await Promise.resolve();
    return (
      [...this.agentRuns]
        .reverse()
        .find(
          (run) =>
            run.taskId === taskId &&
            run.role === role &&
            run.revision === revision,
        ) ?? null
    );
  }

  async findVerificationRun(
    taskId: TaskId,
    revision: number,
  ): Promise<VerificationRunRecord | null> {
    await Promise.resolve();
    return (
      this.verificationRuns.find(
        (run) => run.taskId === taskId && run.revision === revision,
      ) ?? null
    );
  }

  async interruptRunning(
    taskId: TaskId,
    completedAt: IsoTimestamp,
    error: FactoryErrorData,
  ): Promise<InterruptedRunCounts> {
    await Promise.resolve();
    const counts = { agentRuns: 0, toolCalls: 0 };
    for (const [index, run] of this.agentRuns.entries()) {
      if (run.taskId !== taskId || run.status !== "running") continue;
      this.agentRuns[index] = { ...run, status: "failed", error, completedAt };
      counts.agentRuns += 1;
    }
    for (const [index, call] of this.toolCalls.entries()) {
      if (call.taskId !== taskId || call.status !== "running") continue;
      this.toolCalls[index] = { ...call, status: "failed", error, completedAt };
      counts.toolCalls += 1;
    }
    return counts;
  }

  add(task: Task): void {
    this.tasks.set(task.id, TaskSchema.parse(task));
  }

  eventTypes(taskId: TaskId): string[] {
    return (this.events.get(taskId) ?? []).map((event) => event.type);
  }

  private appendRaw(value: NewFactoryEvent): FactoryEvent {
    const event = NewFactoryEventSchema.parse(value);
    const list = this.events.get(event.taskId) ?? [];
    const stored = FactoryEventSchema.parse({
      ...event,
      sequence: list.length + 1,
    });
    list.push(stored);
    this.events.set(event.taskId, list);
    return stored;
  }

  private notFound(id: TaskId): FactoryError {
    return new FactoryError({
      code: "not_found",
      message: `Task not found: ${id}`,
      retryable: false,
      details: { taskId: id },
    });
  }
}

export class FakeWorkspace implements WorkspaceManager {
  readonly workspace = WorkspaceSchema.parse({
    repositoryRoot: "/repo",
    worktreePath: "/worktree/task",
    branchName: "factory/task",
    baseRef: "main",
    baseSha: BASE_SHA,
    preparedAt: NOW,
  });
  snapshots: string[] = [];
  readonly captureBudgets: TaskBudgets[] = [];
  captures = 0;

  async resolveBaseSha(): Promise<GitObjectId> {
    await Promise.resolve();
    return GitObjectIdSchema.parse(BASE_SHA);
  }

  async prepare(): Promise<Workspace> {
    await Promise.resolve();
    return this.workspace;
  }

  async captureSnapshot(
    _workspace: Workspace,
    budgets: TaskBudgets,
  ): Promise<WorkspaceSnapshot> {
    await Promise.resolve();
    const hash = this.snapshots.shift() ?? HASH_A;
    this.captureBudgets.push(budgets);
    this.captures += 1;
    return WorkspaceSnapshotSchema.parse({ hash, capturedAt: NOW });
  }

  async remove(): Promise<void> {
    await Promise.resolve();
  }
}

export class FakeVerification implements VerificationRunner {
  readonly calls: VerificationInput[] = [];
  outcomes: boolean[] = [];

  async run(input: VerificationInput): Promise<VerificationEvidence> {
    await Promise.resolve();
    this.calls.push(input);
    const passed = this.outcomes.shift() ?? true;
    return VerificationEvidenceSchema.parse({
      id: `verification_fake_${String(this.calls.length)}`,
      passed,
      snapshotHash: input.snapshot.hash,
      commands: input.commandNames.map((name) => ({
        name,
        exitCode: passed ? 0 : 1,
        timedOut: false,
        startedAt: NOW,
        completedAt: NOW,
        durationMs: 1,
        stdout: passed ? "ok" : "",
        stderr: passed ? "" : "failed",
        stdoutTruncated: false,
        stderrTruncated: false,
      })),
      startedAt: NOW,
      completedAt: NOW,
    });
  }
}

export function task(overrides: Partial<Task> = {}): Task {
  return TaskSchema.parse({
    id: "task_test",
    objective: "Implement the requested change",
    repositoryRoot: "/repo",
    baseRef: "main",
    policy: {
      allowedTools: ["read_file", "write_file"],
      readablePaths: ["src"],
      writablePaths: ["src"],
      deniedPaths: [".git"],
      writableExtensions: [".ts"],
      verificationCommands: [
        {
          name: "test",
          executable: "pnpm",
          args: ["test"],
          timeoutMs: 10_000,
          inheritEnvironment: ["PATH"],
          fixedEnvironment: { CI: "1" },
        },
      ],
    },
    status: "preparing",
    plan: null,
    workspace: null,
    revisionCount: 0,
    budgets: {
      maxRevisions: 2,
      maxModelTurnsPerRole: 3,
      maxToolCallsPerTurn: 3,
      modelTimeoutMs: 10_000,
      toolTimeoutMs: 10_000,
      taskTimeoutMs: 60_000,
      maxFileBytes: 10_000,
      maxOutputBytes: 10_000,
      maxDiffBytes: 10_000,
    },
    result: null,
    failure: null,
    cancellationRequestedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
}
