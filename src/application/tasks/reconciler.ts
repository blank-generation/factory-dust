import { z } from "zod";

import {
  FactoryError,
  ReviewResultSchema,
  VerificationEvidenceSchema,
  WorkspaceSnapshotSchema,
  isTerminalTaskStatus,
  type FactoryErrorData,
  type FactoryEvent,
  type JsonValue,
  type Task,
  type TaskId,
  type TaskStatus,
  type VerificationEvidence,
  type WorkspaceSnapshot,
} from "../../domain/index.js";
import type {
  Clock,
  EventRepository,
  IdGenerator,
  InterruptedRunCounts,
  RunRepository,
  TaskRepository,
  WorkspaceManager,
} from "../../ports/index.js";

import type { RepairFeedback } from "../agents/index.js";

import type { TaskResumeState } from "./workflow.js";

export const ACTIVE_TASK_STATUSES = [
  "preparing",
  "planning",
  "executing",
  "verifying",
  "reviewing",
  "revising",
] as const satisfies readonly TaskStatus[];

export const DEFAULT_MAX_RESUME_ATTEMPTS = 1;

const EVENT_PAGE_SIZE = 1_000;

const INTERRUPTED_RUN_ERROR: FactoryErrorData = {
  code: "internal_error",
  message: "Run was interrupted by a service shutdown or crash",
  retryable: true,
  details: null,
};

const WorkerSummarySchema = z.string().min(1);

/** A task whose interrupted stage will restart before queued work runs. */
export interface TaskResumeEntry {
  taskId: TaskId;
  status: TaskStatus;
  remainingMs: number;
  state: TaskResumeState;
}

export interface ReconciliationReport {
  resumed: TaskResumeEntry[];
  blocked: TaskId[];
  cancelled: TaskId[];
}

export interface TaskRunHistory {
  claimedAt: string | null;
  activeElapsedMs: number;
  resumeAttempts: number;
  latestRevisionRequest: FactoryEvent | null;
}

/**
 * Summarizes a task's ordered events. Active time is measured per run segment,
 * from claim or resume to the last event before the next resume, so service
 * downtime is not charged to the task deadline.
 */
export function summarizeTaskHistory(
  events: readonly FactoryEvent[],
): TaskRunHistory {
  let claimedAt: string | null = null;
  let segmentStart: number | null = null;
  let lastAt: number | null = null;
  let activeElapsedMs = 0;
  let resumeAttempts = 0;
  let latestRevisionRequest: FactoryEvent | null = null;

  for (const event of events) {
    const at = Date.parse(event.occurredAt);
    if (event.type === "task.claimed" && claimedAt === null) {
      claimedAt = event.occurredAt;
      segmentStart = at;
    } else if (event.type === "task.resumed") {
      if (segmentStart !== null && lastAt !== null) {
        activeElapsedMs += Math.max(0, lastAt - segmentStart);
      }
      segmentStart = at;
      resumeAttempts += 1;
    } else if (event.type === "task.revision_requested") {
      latestRevisionRequest = event;
    }
    lastAt = at;
  }
  if (segmentStart !== null && lastAt !== null) {
    activeElapsedMs += Math.max(0, lastAt - segmentStart);
  }
  return { claimedAt, activeElapsedMs, resumeAttempts, latestRevisionRequest };
}

type ResumeDecision =
  | { kind: "resume"; state: TaskResumeState }
  | { kind: "block"; reason: string; failure: FactoryErrorData };

const EMPTY_RESUME_STATE: TaskResumeState = {
  workerSummary: null,
  evidence: null,
  feedback: null,
};

function block(
  reason: string,
  code: FactoryErrorData["code"],
  message: string,
): ResumeDecision {
  return {
    kind: "block",
    reason,
    failure: { code, message, retryable: false, details: null },
  };
}

function missing(status: TaskStatus, what: string): ResumeDecision {
  return block(
    "missing_resume_state",
    "internal_error",
    `Cannot resume ${status}: persisted ${what} is missing`,
  );
}

function errorData(
  error: unknown,
  fallbackCode: FactoryErrorData["code"],
): FactoryErrorData {
  if (error instanceof FactoryError) return error.toJSON();
  return {
    code: fallbackCode,
    message: error instanceof Error ? error.message : "Unknown error",
    retryable: false,
    details: null,
  };
}

function feedbackFrom(event: FactoryEvent): RepairFeedback | null {
  if (event.actor === "reviewer") {
    const review = ReviewResultSchema.safeParse(event.payload);
    return review.success ? { source: "reviewer", review: review.data } : null;
  }
  const verification = VerificationEvidenceSchema.safeParse(event.payload);
  return verification.success
    ? { source: "verification", verification: verification.data }
    : null;
}

export interface StartupReconcilerOptions {
  tasks: TaskRepository;
  events: EventRepository;
  runs: RunRepository;
  workspace: WorkspaceManager;
  clock: Clock;
  ids: IdGenerator;
  maxResumeAttempts?: number;
}

/**
 * Reconciles tasks left in active statuses by a previous process (D-029):
 * interrupted runs are closed, then each task is cancelled, resumed at the
 * start of its interrupted stage, or blocked with the reason it cannot resume.
 */
export class StartupReconciler {
  readonly #tasks: TaskRepository;
  readonly #events: EventRepository;
  readonly #runs: RunRepository;
  readonly #workspace: WorkspaceManager;
  readonly #clock: Clock;
  readonly #ids: IdGenerator;
  readonly #maxResumeAttempts: number;

  constructor(options: StartupReconcilerOptions) {
    this.#tasks = options.tasks;
    this.#events = options.events;
    this.#runs = options.runs;
    this.#workspace = options.workspace;
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#maxResumeAttempts =
      options.maxResumeAttempts ?? DEFAULT_MAX_RESUME_ATTEMPTS;
  }

  async reconcileInterruptedTasks(): Promise<ReconciliationReport> {
    const report: ReconciliationReport = {
      resumed: [],
      blocked: [],
      cancelled: [],
    };
    const active = await this.#tasks.findByStatuses(ACTIVE_TASK_STATUSES);
    for (const task of active) {
      const current = await this.#tasks.findById(task.id);
      if (current === null) continue;
      if (isTerminalTaskStatus(current.status)) continue;
      if (current.status !== task.status) continue;
      await this.#reconcile(current, report);
    }
    return report;
  }

  async #reconcile(task: Task, report: ReconciliationReport): Promise<void> {
    const interrupted = await this.#runs.interruptRunning(
      task.id,
      this.#clock.now(),
      INTERRUPTED_RUN_ERROR,
    );

    if (task.cancellationRequestedAt !== null) {
      await this.#transition(task, "cancelled", {}, "task.cancelled", {
        reason: "cancellation_requested",
        previousStatus: task.status,
      });
      report.cancelled.push(task.id);
      return;
    }

    let history: TaskRunHistory;
    try {
      history = summarizeTaskHistory(await this.#loadEvents(task.id));
    } catch (error) {
      // Corrupt history for one task must not prevent later tasks or the API
      // from starting. Persist a terminal recovery record for this task.
      await this.#transition(
        task,
        "blocked",
        { failure: errorData(error, "persistence_error") },
        "task.recovered",
        {
          previousStatus: task.status,
          reason: "resume_state_unreadable",
          ...this.#interruptedPayload(interrupted),
        },
      );
      report.blocked.push(task.id);
      return;
    }
    const remainingMs = task.budgets.taskTimeoutMs - history.activeElapsedMs;
    let decision: ResumeDecision;
    if (this.#maxResumeAttempts === 0) {
      decision = block(
        "resume_disabled",
        "budget_exhausted",
        "Task was interrupted and automatic resume is disabled",
      );
    } else if (history.resumeAttempts >= this.#maxResumeAttempts) {
      decision = block(
        "resume_attempts_exhausted",
        "budget_exhausted",
        "Task was interrupted and its resume attempts are exhausted",
      );
    } else if (history.claimedAt === null) {
      decision = missing(task.status, "claim event");
    } else if (remainingMs <= 0) {
      decision = block(
        "deadline_exhausted",
        "budget_exhausted",
        "Task was interrupted with no task time remaining",
      );
    } else {
      try {
        decision = await this.#resumeDecision(task, history);
      } catch (error) {
        // One unreadable task must not prevent the service from starting.
        decision = {
          kind: "block",
          reason: "resume_state_unreadable",
          failure: errorData(error, "persistence_error"),
        };
      }
    }

    if (decision.kind === "block") {
      await this.#transition(
        task,
        "blocked",
        { failure: decision.failure },
        "task.recovered",
        {
          previousStatus: task.status,
          reason: decision.reason,
          ...this.#interruptedPayload(interrupted),
        },
      );
      report.blocked.push(task.id);
      return;
    }

    await this.#events.append({
      id: this.#ids.eventId(),
      taskId: task.id,
      type: "task.resumed",
      actor: "system",
      agentRunId: null,
      revision: task.revisionCount,
      occurredAt: this.#clock.now(),
      payload: {
        status: task.status,
        attempt: history.resumeAttempts + 1,
        remainingMs,
        ...this.#interruptedPayload(interrupted),
      },
    });
    report.resumed.push({
      taskId: task.id,
      status: task.status,
      remainingMs,
      state: decision.state,
    });
  }

  async #resumeDecision(
    task: Task,
    history: TaskRunHistory,
  ): Promise<ResumeDecision> {
    const { status } = task;
    if (status === "preparing") {
      return { kind: "resume", state: EMPTY_RESUME_STATE };
    }
    if (task.workspace === null) return missing(status, "workspace");
    if (status !== "planning" && task.plan === null) {
      return missing(status, "plan");
    }

    let snapshot: WorkspaceSnapshot;
    try {
      snapshot = WorkspaceSnapshotSchema.parse(
        await this.#workspace.captureSnapshot(task.workspace, task.budgets, {
          signal: AbortSignal.timeout(task.budgets.toolTimeoutMs),
        }),
      );
    } catch (error) {
      return {
        kind: "block",
        reason: "workspace_unavailable",
        failure: errorData(error, "workspace_error"),
      };
    }

    if (status === "planning" || status === "executing") {
      return { kind: "resume", state: EMPTY_RESUME_STATE };
    }

    if (status === "revising") {
      const request = history.latestRevisionRequest;
      const feedback =
        request !== null && request.revision === task.revisionCount
          ? feedbackFrom(request)
          : null;
      if (feedback === null) return missing(status, "revision feedback");
      return { kind: "resume", state: { ...EMPTY_RESUME_STATE, feedback } };
    }

    const worker = await this.#runs.findLatestAgentRun(
      task.id,
      "worker",
      task.revisionCount,
    );
    const summary = WorkerSummarySchema.safeParse(worker?.output);
    if (worker?.status !== "completed" || !summary.success) {
      return missing(status, "worker summary");
    }
    const saved = await this.#runs.findVerificationRun(
      task.id,
      task.revisionCount,
    );
    const evidence: VerificationEvidence | null = saved?.evidence ?? null;
    if (status === "reviewing" && evidence?.passed !== true) {
      return missing(status, "passing verification evidence");
    }
    if (evidence !== null && evidence.snapshotHash !== snapshot.hash) {
      return block(
        "workspace_changed",
        "workspace_error",
        "Workspace changed after verification while the task was interrupted",
      );
    }
    return {
      kind: "resume",
      state: { workerSummary: summary.data, evidence, feedback: null },
    };
  }

  async #loadEvents(taskId: TaskId): Promise<FactoryEvent[]> {
    const events: FactoryEvent[] = [];
    let after: number | null = null;
    for (;;) {
      const page = await this.#events.listForTask(
        taskId,
        after,
        EVENT_PAGE_SIZE,
      );
      events.push(...page.events);
      if (page.nextSequence === null) return events;
      after = page.nextSequence;
    }
  }

  #interruptedPayload(counts: InterruptedRunCounts): Record<string, number> {
    return {
      interruptedAgentRuns: counts.agentRuns,
      interruptedToolCalls: counts.toolCalls,
    };
  }

  async #transition(
    task: Task,
    nextStatus: "blocked" | "cancelled",
    mutation: { failure?: FactoryErrorData },
    type: "task.recovered" | "task.cancelled",
    payload: JsonValue,
  ): Promise<void> {
    const updatedAt = this.#clock.now();
    await this.#tasks.transition({
      taskId: task.id,
      expectedStatus: task.status,
      nextStatus,
      updatedAt,
      mutation,
      event: {
        id: this.#ids.eventId(),
        taskId: task.id,
        type,
        actor: "system",
        agentRunId: null,
        revision: task.revisionCount,
        occurredAt: updatedAt,
        payload,
      },
    });
  }
}
