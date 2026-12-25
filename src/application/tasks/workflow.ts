import { createHash } from "node:crypto";

import {
  FactoryError,
  JsonValueSchema,
  TaskResultSchema,
  VerificationEvidenceSchema,
  WorkspaceSchema,
  WorkspaceSnapshotSchema,
  TaskSchema,
  TaskPlanSchema,
  ReviewResultSchema,
  isTerminalTaskStatus,
  type AgentRole,
  type FactoryErrorData,
  type FactoryEventType,
  type JsonValue,
  type ReviewResult,
  type Task,
  type TaskBudgets,
  type TaskPlan,
  type VerificationEvidence,
  type Workspace,
} from "../../domain/index.js";
import type {
  Clock,
  EventRepository,
  IdGenerator,
  RunRepository,
  TaskMutation,
  TaskRepository,
  WorkspaceManager,
} from "../../ports/index.js";

import type { RepairFeedback, WorkerResult } from "../agents/index.js";

import type {
  DiffProvider,
  RepositoryContextCollector,
  TaskRuntime,
  TaskRuntimeFactory,
} from "./ports.js";

const EMPTY_MUTATION: TaskMutation = {};

/**
 * Persisted state recovered for a task whose interrupted stage restarts after
 * a service crash (D-029). Values belong to the task's current revision.
 */
export interface TaskResumeState {
  workerSummary: string | null;
  evidence: VerificationEvidence | null;
  feedback: RepairFeedback | null;
}

export interface TaskWorkflowRunOptions {
  deadlineAt: string;
  signal: AbortSignal;
  resume?: TaskResumeState;
}

export interface TaskWorkflowRunner {
  run(task: Task, options: TaskWorkflowRunOptions): Promise<Task>;
}

export interface TaskWorkflowOptions {
  tasks: TaskRepository;
  events: EventRepository;
  runs: RunRepository;
  workspace: WorkspaceManager;
  runtimeFactory: TaskRuntimeFactory;
  repositoryContext: RepositoryContextCollector;
  diffProvider: DiffProvider;
  clock: Clock;
  ids: IdGenerator;
}

function json(value: unknown): JsonValue {
  return JsonValueSchema.parse(value);
}

function errorData(error: unknown): FactoryErrorData {
  if (error instanceof FactoryError) return error.toJSON();
  return {
    code: "internal_error",
    message: error instanceof Error ? error.message : "Unknown error",
    retryable: false,
    details: null,
  };
}

function assertNotCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new FactoryError({
      code: "cancelled",
      message: "Task was cancelled",
      retryable: false,
      details: null,
    });
  }
}

function diffHashOf(completeDiff: string): string {
  return createHash("sha256").update(completeDiff, "utf8").digest("hex");
}

function revisionsExhausted(message: string): FactoryErrorData {
  return {
    code: "budget_exhausted",
    message,
    retryable: false,
    details: null,
  };
}

export class TaskWorkflow implements TaskWorkflowRunner {
  readonly #tasks: TaskRepository;
  readonly #events: EventRepository;
  readonly #runs: RunRepository;
  readonly #workspace: WorkspaceManager;
  readonly #runtimeFactory: TaskRuntimeFactory;
  readonly #repositoryContext: RepositoryContextCollector;
  readonly #diffProvider: DiffProvider;
  readonly #clock: Clock;
  readonly #ids: IdGenerator;

  constructor(options: TaskWorkflowOptions) {
    this.#tasks = options.tasks;
    this.#events = options.events;
    this.#runs = options.runs;
    this.#workspace = options.workspace;
    this.#runtimeFactory = options.runtimeFactory;
    this.#repositoryContext = options.repositoryContext;
    this.#diffProvider = options.diffProvider;
    this.#clock = options.clock;
    this.#ids = options.ids;
  }

  async run(taskValue: Task, options: TaskWorkflowRunOptions): Promise<Task> {
    const { deadlineAt } = options;
    let task = TaskSchema.parse(taskValue);
    const timeout = new AbortController();
    const signal = AbortSignal.any([options.signal, timeout.signal]);
    const remaining = Date.parse(deadlineAt) - Date.parse(this.#clock.now());
    const timer = setTimeout(
      () => {
        timeout.abort();
      },
      Math.max(0, remaining),
    );
    let workspace: Workspace | null = task.workspace;
    let plan: TaskPlan | null = task.plan;
    let revisionCount = task.revisionCount;
    let lastSummary: string | null = options.resume?.workerSummary ?? null;
    let evidence: VerificationEvidence | null =
      options.resume?.evidence ?? null;
    let feedback: RepairFeedback | null = options.resume?.feedback ?? null;
    let reuseEvidence = task.status === "verifying" && evidence !== null;

    try {
      if (!Number.isFinite(remaining) || remaining <= 0) {
        throw new FactoryError({
          code: "budget_exhausted",
          message: "Task deadline exhausted",
          retryable: false,
          details: null,
        });
      }
      const runtime = await this.#runtimeFactory(task);

      for (;;) {
        assertNotCancelled(signal);
        const persisted = await this.#tasks.findById(task.id);
        if (
          persisted?.cancellationRequestedAt !== null &&
          persisted?.cancellationRequestedAt !== undefined
        ) {
          throw new FactoryError({
            code: "cancelled",
            message: "Cancellation requested",
            retryable: false,
            details: null,
          });
        }

        if (task.status === "preparing") {
          const baseSha = await this.#workspace.resolveBaseSha(
            task.repositoryRoot,
            task.baseRef,
            { signal },
          );
          workspace = await this.#workspace.prepare(
            {
              taskId: task.id,
              repositoryRoot: task.repositoryRoot,
              baseRef: task.baseRef,
              baseSha,
            },
            { signal },
          );
          task = await this.#transition(
            task,
            "planning",
            { workspace },
            "workspace.prepared",
            "system",
          );
        } else if (task.status === "planning") {
          const activeWorkspace = this.#requireWorkspace(workspace);
          const repositoryContext = await this.#repositoryContext.collect(
            activeWorkspace,
            { signal },
            task,
          );
          plan = await this.#invokePlanner(
            task,
            runtime,
            repositoryContext,
            revisionCount,
            deadlineAt,
            signal,
          );
          task = await this.#transition(
            task,
            "executing",
            { plan },
            "plan.created",
            "planner",
          );
        } else if (task.status === "executing") {
          lastSummary = await this.#invokeWorker(
            task,
            runtime,
            this.#requireWorkspace(workspace),
            plan,
            null,
            revisionCount,
            deadlineAt,
            signal,
          );
          task = await this.#transition(
            task,
            "verifying",
            EMPTY_MUTATION,
            "agent.completed",
            "worker",
          );
        } else if (task.status === "revising") {
          lastSummary = await this.#invokeWorker(
            task,
            runtime,
            this.#requireWorkspace(workspace),
            plan,
            feedback,
            revisionCount,
            deadlineAt,
            signal,
          );
          task = await this.#transition(
            task,
            "verifying",
            EMPTY_MUTATION,
            "agent.completed",
            "worker",
          );
        } else if (task.status === "verifying") {
          evidence = reuseEvidence
            ? this.#requireEvidence(evidence)
            : await this.#verify(
                task,
                runtime,
                this.#requireWorkspace(workspace),
                revisionCount,
                signal,
              );
          reuseEvidence = false;
          if (evidence.passed) {
            task = await this.#transition(
              task,
              "reviewing",
              EMPTY_MUTATION,
              "verification.completed",
              "system",
              json(evidence),
            );
          } else if (revisionCount < task.budgets.maxRevisions) {
            revisionCount += 1;
            feedback = { source: "verification", verification: evidence };
            task = await this.#transition(
              task,
              "revising",
              { revisionCount },
              "task.revision_requested",
              "system",
              json(evidence),
            );
          } else {
            return await this.#transition(
              task,
              "blocked",
              {
                failure: revisionsExhausted(
                  "Verification failed with no revisions remaining",
                ),
              },
              "task.blocked",
              "system",
              json(evidence),
            );
          }
        } else if (task.status === "reviewing") {
          if (lastSummary === null) {
            throw new FactoryError({
              code: "internal_error",
              message: "Reviewing without a worker summary",
              retryable: false,
              details: null,
            });
          }
          const activeWorkspace = this.#requireWorkspace(workspace);
          await this.#assertReviewedSnapshot(
            activeWorkspace,
            this.#requireEvidence(evidence),
            task.budgets,
            signal,
          );
          const completeDiff = await this.#diffProvider.capture(
            activeWorkspace,
            {
              signal,
            },
            task,
          );
          const diffHash = diffHashOf(completeDiff);
          const review = await this.#invokeReviewer(
            task,
            runtime,
            this.#requirePlan(plan),
            lastSummary,
            completeDiff,
            this.#requireEvidence(evidence),
            revisionCount,
            deadlineAt,
            signal,
          );
          if (review.approved) {
            await this.#assertReviewedSnapshot(
              activeWorkspace,
              this.#requireEvidence(evidence),
              task.budgets,
              signal,
            );
            assertNotCancelled(signal);
            const result = TaskResultSchema.parse({
              workerSummary: lastSummary,
              snapshotHash: this.#requireEvidence(evidence).snapshotHash,
              diffHash,
              verification: this.#requireEvidence(evidence),
              review,
            });
            return await this.#transition(
              task,
              "completed",
              { result },
              "task.completed",
              "reviewer",
              json(review),
            );
          }
          if (revisionCount < task.budgets.maxRevisions) {
            revisionCount += 1;
            feedback = { source: "reviewer", review };
            task = await this.#transition(
              task,
              "revising",
              { revisionCount },
              "task.revision_requested",
              "reviewer",
              json(review),
            );
          } else {
            return await this.#transition(
              task,
              "blocked",
              {
                failure: revisionsExhausted(
                  "Review rejected with no revisions remaining",
                ),
              },
              "task.blocked",
              "reviewer",
              json(review),
            );
          }
        } else {
          throw new FactoryError({
            code: "internal_error",
            message: `Workflow reached an unexpected status: ${task.status}`,
            retryable: false,
            details: { status: task.status },
          });
        }
      }
    } catch (error) {
      if (options.signal.aborted) {
        return await this.#terminalize(
          task,
          new FactoryError({
            code: "cancelled",
            message: "Task was cancelled",
            retryable: false,
            details: null,
          }),
        );
      }
      if (timeout.signal.aborted) {
        return await this.#terminalize(
          task,
          new FactoryError({
            code: "timeout",
            message: "Task deadline exceeded",
            retryable: false,
            details: null,
          }),
        );
      }
      return await this.#terminalize(task, error);
    } finally {
      clearTimeout(timer);
    }
  }

  async #assertReviewedSnapshot(
    workspace: Workspace,
    evidence: VerificationEvidence,
    budgets: TaskBudgets,
    signal: AbortSignal,
  ): Promise<void> {
    const snapshot = WorkspaceSnapshotSchema.parse(
      await this.#workspace.captureSnapshot(workspace, budgets, { signal }),
    );
    if (snapshot.hash !== evidence.snapshotHash) {
      throw new FactoryError({
        code: "workspace_error",
        message: "Workspace changed after verification",
        retryable: false,
        details: null,
      });
    }
  }

  async #terminalize(task: Task, error: unknown): Promise<Task> {
    if (isTerminalTaskStatus(task.status)) return task;
    const data = errorData(error);
    if (data.code === "cancelled") {
      return this.#transition(
        task,
        "cancelled",
        EMPTY_MUTATION,
        "task.cancelled",
        "system",
        json(data),
      );
    }
    if (data.code === "budget_exhausted") {
      return this.#transition(
        task,
        "blocked",
        { failure: data },
        "task.blocked",
        "system",
        json(data),
      );
    }
    return this.#transition(
      task,
      "failed",
      { failure: data },
      "task.failed",
      "system",
      json(data),
    );
  }

  async #transition(
    task: Task,
    nextStatus: Task["status"],
    mutation: TaskMutation,
    type: FactoryEventType,
    actor: "system" | "planner" | "worker" | "reviewer",
    payload: JsonValue = null,
  ): Promise<Task> {
    const updatedAt = this.#clock.now();
    return this.#tasks.transition({
      taskId: task.id,
      expectedStatus: task.status,
      nextStatus,
      updatedAt,
      mutation,
      event: {
        id: this.#ids.eventId(),
        taskId: task.id,
        type,
        actor,
        agentRunId: null,
        revision: mutation.revisionCount ?? task.revisionCount,
        occurredAt: updatedAt,
        payload,
      },
    });
  }

  async #append(
    task: Task,
    type: FactoryEventType,
    actor: "system" | "planner" | "worker" | "reviewer",
    agentRunId: ReturnType<IdGenerator["agentRunId"]> | null,
    revision: number,
    payload: JsonValue = null,
  ): Promise<void> {
    await this.#events.append({
      id: this.#ids.eventId(),
      taskId: task.id,
      type,
      actor,
      agentRunId,
      revision,
      occurredAt: this.#clock.now(),
      payload,
    });
  }

  async #invokePlanner(
    task: Task,
    runtime: TaskRuntime,
    repositoryContext: string,
    revision: number,
    deadlineAt: string,
    signal: AbortSignal,
  ): Promise<TaskPlan> {
    return this.#withAgentRun(
      task,
      runtime,
      "planner",
      revision,
      { objective: task.objective },
      async () =>
        TaskPlanSchema.parse(
          await runtime.planner.createPlan({
            objective: task.objective,
            repositoryContext,
            budgets: task.budgets,
            deadlineAt,
            signal,
          }),
        ),
    );
  }

  async #invokeWorker(
    task: Task,
    runtime: TaskRuntime,
    workspace: Workspace,
    plan: TaskPlan | null,
    feedback: RepairFeedback | null,
    revision: number,
    deadlineAt: string,
    signal: AbortSignal,
  ): Promise<string> {
    const activePlan = this.#requirePlan(plan);
    return this.#withAgentRun(
      task,
      runtime,
      "worker",
      revision,
      { plan: activePlan },
      (agentRunId) => {
        const base = {
          taskId: task.id,
          agentRunId,
          workspace,
          objective: task.objective,
          plan: activePlan,
          allowedTools: task.policy.allowedTools,
          verificationCommands: task.policy.verificationCommands.map(
            (command) => command.name,
          ),
          budgets: task.budgets,
          deadlineAt,
          signal,
        };
        const operation: Promise<WorkerResult> =
          feedback === null
            ? runtime.worker.execute(base)
            : runtime.worker.repair({ ...base, feedback });
        return operation.then((result) => result.summary);
      },
    );
  }

  async #invokeReviewer(
    task: Task,
    runtime: TaskRuntime,
    plan: TaskPlan,
    workerSummary: string,
    completeDiff: string,
    verification: VerificationEvidence,
    revision: number,
    deadlineAt: string,
    signal: AbortSignal,
  ): Promise<ReviewResult> {
    return this.#withAgentRun(
      task,
      runtime,
      "reviewer",
      revision,
      { objective: task.objective },
      async () =>
        ReviewResultSchema.parse(
          await runtime.reviewer.review({
            objective: task.objective,
            plan,
            workerSummary,
            completeDiff,
            verification,
            budgets: task.budgets,
            deadlineAt,
            signal,
          }),
        ),
    );
  }

  async #withAgentRun<T>(
    task: Task,
    runtime: TaskRuntime,
    role: AgentRole,
    revision: number,
    input: JsonValue,
    operation: (
      agentRunId: ReturnType<IdGenerator["agentRunId"]>,
    ) => Promise<T>,
  ): Promise<T> {
    const agentRunId = this.#ids.agentRunId();
    const binding = runtime.roles[role];
    await this.#runs.createAgentRun({
      id: agentRunId,
      taskId: task.id,
      role,
      provider: binding.provider,
      model: binding.model,
      status: "running",
      revision,
      input,
      output: null,
      usage: null,
      error: null,
      startedAt: this.#clock.now(),
      completedAt: null,
    });
    await this.#append(task, "agent.started", role, agentRunId, revision, {
      role,
    });

    try {
      const result = await operation(agentRunId);
      await this.#runs.updateAgentRun(agentRunId, {
        status: "completed",
        output: json(result),
        usage: runtime.takeUsage?.(role) ?? null,
        error: null,
        completedAt: this.#clock.now(),
      });
      return result;
    } catch (error) {
      const data = errorData(error);
      await this.#runs.updateAgentRun(agentRunId, {
        status: data.code === "cancelled" ? "cancelled" : "failed",
        output: null,
        usage: runtime.takeUsage?.(role) ?? null,
        error: data,
        completedAt: this.#clock.now(),
      });
      await this.#append(
        task,
        "agent.failed",
        role,
        agentRunId,
        revision,
        json(data),
      );
      throw error;
    }
  }

  async #verify(
    task: Task,
    runtime: TaskRuntime,
    workspace: Workspace,
    revision: number,
    signal: AbortSignal,
  ): Promise<VerificationEvidence> {
    await this.#append(task, "verification.started", "system", null, revision, {
      commandNames: task.policy.verificationCommands.map(
        (command) => command.name,
      ),
    });
    const snapshot = WorkspaceSnapshotSchema.parse(
      await this.#workspace.captureSnapshot(workspace, task.budgets, {
        signal,
      }),
    );
    const evidence = VerificationEvidenceSchema.parse(
      await runtime.verification.run(
        {
          taskId: task.id,
          workspace,
          snapshot,
          commandNames: task.policy.verificationCommands.map(
            (command) => command.name,
          ),
        },
        { signal },
      ),
    );
    const required = task.policy.verificationCommands.map(
      (command) => command.name,
    );
    if (
      evidence.snapshotHash !== snapshot.hash ||
      (evidence.passed &&
        (evidence.commands.length !== required.length ||
          evidence.commands.some(
            (command, index) => command.name !== required[index],
          )))
    ) {
      throw new FactoryError({
        code: "verification_failed",
        message:
          "Verification evidence does not match the requested snapshot and commands",
        retryable: false,
        details: null,
      });
    }
    const stable = await this.#ensureSnapshotStable(
      workspace,
      snapshot.hash,
      evidence,
      task.budgets,
      signal,
    );
    await this.#runs.saveVerificationRun({
      taskId: task.id,
      revision,
      evidence: stable,
    });
    return stable;
  }

  async #ensureSnapshotStable(
    workspace: Workspace,
    snapshotHash: string,
    evidence: VerificationEvidence,
    budgets: TaskBudgets,
    signal: AbortSignal,
  ): Promise<VerificationEvidence> {
    const after = await this.#workspace.captureSnapshot(workspace, budgets, {
      signal,
    });
    if (after.hash === snapshotHash) {
      return evidence;
    }
    return VerificationEvidenceSchema.parse({
      ...evidence,
      passed: false,
      commands: [
        ...evidence.commands,
        {
          name: "snapshot_stable",
          exitCode: 1,
          timedOut: false,
          startedAt: evidence.completedAt,
          completedAt: after.capturedAt,
          durationMs: 0,
          stdout: "",
          stderr: `Workspace changed during verification: ${snapshotHash} -> ${after.hash}`,
          stdoutTruncated: false,
          stderrTruncated: false,
        },
      ],
    });
  }

  #requireWorkspace(workspace: Workspace | null): Workspace {
    if (workspace === null) {
      throw new FactoryError({
        code: "internal_error",
        message: "Workflow requires a prepared workspace",
        retryable: false,
        details: null,
      });
    }
    return WorkspaceSchema.parse(workspace);
  }

  #requirePlan(plan: TaskPlan | null): TaskPlan {
    if (plan === null) {
      throw new FactoryError({
        code: "internal_error",
        message: "Workflow requires a task plan",
        retryable: false,
        details: null,
      });
    }
    return plan;
  }

  #requireEvidence(
    evidence: VerificationEvidence | null,
  ): VerificationEvidence {
    if (evidence === null) {
      throw new FactoryError({
        code: "internal_error",
        message: "Workflow requires verification evidence",
        retryable: false,
        details: null,
      });
    }
    return evidence;
  }
}
