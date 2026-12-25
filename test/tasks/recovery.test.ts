import { describe, expect, it } from "vitest";

import {
  SingleConcurrencyTaskRunner,
  StartupReconciler,
  TaskWorkflow,
  summarizeTaskHistory,
  ActiveTaskRegistry,
  type TaskResumeState,
  type TaskRuntime,
  type TaskWorkflowRunOptions,
  type TaskWorkflowRunner,
  type WorkerRepairInput,
  type WorkerResult,
} from "../../src/application/index.js";
import {
  AgentRunIdSchema,
  FactoryError,
  ReviewResultSchema,
  TaskIdSchema,
  TaskPlanSchema,
  ToolCallIdSchema,
  VerificationEvidenceSchema,
  type FactoryEvent,
  type FactoryEventType,
  type JsonValue,
  type Task,
  type TaskStatus,
  type VerificationEvidence,
} from "../../src/domain/index.js";
import {
  FakeClock,
  FakeIds,
  FakeVerification,
  FakeWorkspace,
  HASH_A,
  HASH_B,
  MemoryStore,
  NOW,
  task,
} from "./fakes.js";

const CLAIMED_AT = "2026-09-27T09:00:00.000Z";
const RESTARTED_AT = "2026-09-27T12:00:00.000Z";

const plan = TaskPlanSchema.parse({
  summary: "Implement and test",
  steps: [{ id: "implement", description: "Make the change" }],
  acceptanceCriteria: ["Tests pass"],
});
const approved = ReviewResultSchema.parse({
  approved: true,
  issues: [],
  summary: "Approved",
});
const rejected = ReviewResultSchema.parse({
  approved: false,
  issues: [
    { severity: "major", description: "Needs repair", suggestedFix: "Fix it" },
  ],
  summary: "Rejected",
});

function evidence(
  passed: boolean,
  snapshotHash = HASH_A,
): VerificationEvidence {
  return VerificationEvidenceSchema.parse({
    id: `verification_saved_${passed ? "pass" : "fail"}`,
    passed,
    snapshotHash,
    commands: [
      {
        name: "test",
        exitCode: passed ? 0 : 1,
        timedOut: false,
        startedAt: NOW,
        completedAt: NOW,
        durationMs: 1,
        stdout: "",
        stderr: passed ? "" : "failed",
        stdoutTruncated: false,
        stderrTruncated: false,
      },
    ],
    startedAt: NOW,
    completedAt: NOW,
  });
}

function event(
  type: FactoryEventType,
  occurredAt: string,
  overrides: Partial<FactoryEvent> = {},
): FactoryEvent {
  return {
    id: `event_${type}_${occurredAt}` as FactoryEvent["id"],
    taskId: TaskIdSchema.parse("task_test"),
    sequence: 1,
    type,
    actor: "system",
    agentRunId: null,
    revision: 0,
    occurredAt,
    payload: null,
    ...overrides,
  };
}

interface Fixture {
  store: MemoryStore;
  workspace: FakeWorkspace;
  current: Task;
  reconcile: (
    maxResumeAttempts?: number,
  ) => ReturnType<StartupReconciler["reconcileInterruptedTasks"]>;
  addEvent: (
    type: FactoryEventType,
    occurredAt: string,
    overrides?: {
      actor?: FactoryEvent["actor"];
      revision?: number;
      payload?: JsonValue;
    },
  ) => Promise<void>;
  addWorkerRun: (
    status: "running" | "completed",
    revision?: number,
  ) => Promise<void>;
}

function fixture(status: TaskStatus, overrides: Partial<Task> = {}): Fixture {
  const store = new MemoryStore();
  const workspace = new FakeWorkspace();
  const current = task({
    status,
    workspace: status === "preparing" ? null : workspace.workspace,
    plan: status === "preparing" || status === "planning" ? null : plan,
    ...overrides,
  });
  store.add(current);
  const ids = new FakeIds();
  const addEvent: Fixture["addEvent"] = async (
    type,
    occurredAt,
    extra = {},
  ) => {
    await store.append({
      id: ids.eventId(),
      taskId: current.id,
      type,
      actor: extra.actor ?? "system",
      agentRunId: null,
      revision: extra.revision ?? 0,
      occurredAt,
      payload: extra.payload ?? null,
    });
  };
  return {
    store,
    workspace,
    current,
    addEvent,
    addWorkerRun: async (runStatus, revision = current.revisionCount) => {
      await store.createAgentRun({
        id: ids.agentRunId(),
        taskId: current.id,
        role: "worker",
        provider: "fake-local",
        model: "worker-model",
        status: runStatus,
        revision,
        input: null,
        output: runStatus === "completed" ? "Worker summary" : null,
        usage: null,
        error: null,
        startedAt: CLAIMED_AT,
        completedAt: runStatus === "completed" ? CLAIMED_AT : null,
      });
    },
    reconcile: (maxResumeAttempts) =>
      new StartupReconciler({
        tasks: store,
        events: store,
        runs: store,
        workspace,
        clock: new FakeClock(RESTARTED_AT),
        ids,
        ...(maxResumeAttempts === undefined ? {} : { maxResumeAttempts }),
      }).reconcileInterruptedTasks(),
  };
}

async function claimed(
  f: Fixture,
  lastAt = "2026-09-27T09:00:10.000Z",
): Promise<void> {
  await f.addEvent("task.claimed", CLAIMED_AT);
  await f.addEvent("agent.started", lastAt);
}

function lastEvent(f: Fixture): FactoryEvent | undefined {
  return f.store.events.get(f.current.id)?.at(-1);
}

describe("summarizeTaskHistory", () => {
  it("charges only active run segments and counts resumes", () => {
    const history = summarizeTaskHistory([
      event("task.created", "2026-09-27T08:00:00.000Z"),
      event("task.claimed", "2026-09-27T09:00:00.000Z"),
      event("agent.started", "2026-09-27T09:00:20.000Z"),
      event("task.resumed", "2026-09-27T10:00:00.000Z"),
      event("task.revision_requested", "2026-09-27T10:00:05.000Z", {
        revision: 1,
      }),
      event("agent.started", "2026-09-27T10:00:30.000Z"),
    ]);

    expect(history.claimedAt).toBe("2026-09-27T09:00:00.000Z");
    expect(history.activeElapsedMs).toBe(50_000);
    expect(history.resumeAttempts).toBe(1);
    expect(history.latestRevisionRequest?.revision).toBe(1);
  });

  it("reports an unclaimed task", () => {
    expect(summarizeTaskHistory([event("task.created", NOW)])).toMatchObject({
      claimedAt: null,
      activeElapsedMs: 0,
      resumeAttempts: 0,
    });
  });
});

describe("StartupReconciler resume", () => {
  it("resumes a preparing task with its remaining active time", async () => {
    const f = fixture("preparing");
    await claimed(f);

    const report = await f.reconcile();

    expect(report.resumed).toEqual([
      {
        taskId: f.current.id,
        status: "preparing",
        remainingMs: 50_000,
        state: { workerSummary: null, evidence: null, feedback: null },
      },
    ]);
    expect((await f.store.findById(f.current.id))?.status).toBe("preparing");
    expect(lastEvent(f)).toMatchObject({
      type: "task.resumed",
      occurredAt: RESTARTED_AT,
      payload: {
        status: "preparing",
        attempt: 1,
        remainingMs: 50_000,
        interruptedAgentRuns: 0,
        interruptedToolCalls: 0,
      },
    });
  });

  it("marks interrupted runs failed and resumes an executing task", async () => {
    const f = fixture("executing");
    await claimed(f);
    await f.addWorkerRun("running");
    const runId = f.store.agentRuns[0]?.id ?? AgentRunIdSchema.parse("run_x");
    await f.store.createToolCall({
      id: ToolCallIdSchema.parse("tool_running"),
      taskId: f.current.id,
      agentRunId: runId,
      tool: "write_file",
      status: "running",
      input: null,
      output: null,
      error: null,
      startedAt: CLAIMED_AT,
      completedAt: null,
    });

    const report = await f.reconcile();

    expect(report.resumed.map((entry) => entry.status)).toEqual(["executing"]);
    expect(f.store.agentRuns[0]).toMatchObject({
      status: "failed",
      completedAt: RESTARTED_AT,
      error: { code: "internal_error", retryable: true },
    });
    expect(f.store.toolCalls[0]?.status).toBe("failed");
    expect(lastEvent(f)?.payload).toMatchObject({
      interruptedAgentRuns: 1,
      interruptedToolCalls: 1,
    });
    expect(f.workspace.captures).toBe(1);
  });

  it.each([
    ["system", evidence(false), "verification"],
    ["reviewer", rejected, "reviewer"],
  ] as const)(
    "resumes revising with persisted %s feedback",
    async (actor, payload, source) => {
      const f = fixture("revising", { revisionCount: 1 });
      await claimed(f);
      await f.addEvent("task.revision_requested", "2026-09-27T09:00:20.000Z", {
        actor,
        revision: 1,
        payload: payload as unknown as JsonValue,
      });

      const report = await f.reconcile();

      expect(report.resumed[0]?.state.feedback?.source).toBe(source);
    },
  );

  it("resumes verifying by reusing saved evidence for an unchanged snapshot", async () => {
    const f = fixture("verifying");
    await claimed(f);
    await f.addWorkerRun("completed");
    const saved = evidence(true);
    await f.store.saveVerificationRun({
      taskId: f.current.id,
      revision: 0,
      evidence: saved,
    });

    const report = await f.reconcile();

    expect(report.resumed[0]?.state).toEqual({
      workerSummary: "Worker summary",
      evidence: saved,
      feedback: null,
    });
  });

  it("resumes verifying without saved evidence by verifying again", async () => {
    const f = fixture("verifying");
    await claimed(f);
    await f.addWorkerRun("completed");

    const report = await f.reconcile();

    expect(report.resumed[0]?.state).toEqual({
      workerSummary: "Worker summary",
      evidence: null,
      feedback: null,
    });
  });

  it("resumes reviewing with the passing evidence and worker summary", async () => {
    const f = fixture("reviewing");
    await claimed(f);
    await f.addWorkerRun("completed");
    await f.store.saveVerificationRun({
      taskId: f.current.id,
      revision: 0,
      evidence: evidence(true),
    });

    const report = await f.reconcile();

    expect(report.resumed[0]?.state.workerSummary).toBe("Worker summary");
    expect(report.resumed[0]?.state.evidence?.passed).toBe(true);
  });
});

describe("StartupReconciler blocking", () => {
  async function expectBlocked(
    f: Fixture,
    reason: string,
    code: string,
    maxResumeAttempts?: number,
  ): Promise<void> {
    const report = await f.reconcile(maxResumeAttempts);
    expect(report.blocked).toEqual([f.current.id]);
    expect(report.resumed).toEqual([]);
    const stored = await f.store.findById(f.current.id);
    expect(stored?.status).toBe("blocked");
    expect(stored?.failure?.code).toBe(code);
    expect(lastEvent(f)).toMatchObject({
      type: "task.recovered",
      payload: { previousStatus: f.current.status, reason },
    });
  }

  it("blocks every active status when resume is disabled", async () => {
    const statuses = [
      "preparing",
      "planning",
      "executing",
      "verifying",
      "reviewing",
      "revising",
    ] as const;
    for (const status of statuses) {
      const f = fixture(status);
      await claimed(f);
      await expectBlocked(f, "resume_disabled", "budget_exhausted", 0);
    }
  });

  it("blocks after the resume attempt limit", async () => {
    const f = fixture("executing");
    await claimed(f);
    await f.addEvent("task.resumed", "2026-09-27T10:00:00.000Z");
    await expectBlocked(f, "resume_attempts_exhausted", "budget_exhausted");
  });

  it("blocks when no active task time remains", async () => {
    const f = fixture("executing");
    await claimed(f, "2026-09-27T09:01:00.000Z");
    await expectBlocked(f, "deadline_exhausted", "budget_exhausted");
  });

  it("blocks when the claim event is missing", async () => {
    const f = fixture("executing");
    await expectBlocked(f, "missing_resume_state", "internal_error");
  });

  it.each([
    ["planning", { workspace: null }],
    ["executing", { plan: null }],
  ] as const)(
    "blocks %s when required task state is missing",
    async (status, overrides) => {
      const f = fixture(status, overrides);
      await claimed(f);
      await expectBlocked(f, "missing_resume_state", "internal_error");
    },
  );

  it("blocks revising without feedback for the current revision", async () => {
    const f = fixture("revising", { revisionCount: 1 });
    await claimed(f);
    await f.addEvent("task.revision_requested", "2026-09-27T09:00:20.000Z", {
      revision: 0,
      payload: evidence(false) as unknown as JsonValue,
    });
    await expectBlocked(f, "missing_resume_state", "internal_error");
  });

  it("blocks verifying without a completed worker run", async () => {
    const f = fixture("verifying");
    await claimed(f);
    await f.addWorkerRun("running");
    await expectBlocked(f, "missing_resume_state", "internal_error");
  });

  it("blocks reviewing without passing evidence", async () => {
    const f = fixture("reviewing");
    await claimed(f);
    await f.addWorkerRun("completed");
    await f.store.saveVerificationRun({
      taskId: f.current.id,
      revision: 0,
      evidence: evidence(false),
    });
    await expectBlocked(f, "missing_resume_state", "internal_error");
  });

  it.each(["verifying", "reviewing"] as const)(
    "blocks %s when the workspace changed after saved verification",
    async (status) => {
      const f = fixture(status);
      await claimed(f);
      await f.addWorkerRun("completed");
      await f.store.saveVerificationRun({
        taskId: f.current.id,
        revision: 0,
        evidence: evidence(true, HASH_B),
      });
      await expectBlocked(f, "workspace_changed", "workspace_error");
    },
  );

  it("blocks when the persisted workspace cannot be validated", async () => {
    const f = fixture("planning");
    await claimed(f);
    f.workspace.captureSnapshot = () =>
      Promise.reject(
        new FactoryError({
          code: "workspace_error",
          message: "Managed worktree does not exist",
          retryable: false,
          details: null,
        }),
      );
    await expectBlocked(f, "workspace_unavailable", "workspace_error");
  });

  it("blocks when persisted resume state cannot be read", async () => {
    const f = fixture("verifying");
    await claimed(f);
    f.store.findLatestAgentRun = () =>
      Promise.reject(new Error("corrupt agent run row"));
    await expectBlocked(f, "resume_state_unreadable", "persistence_error");
  });

  it("blocks unreadable event history and continues reconciling later tasks", async () => {
    const store = new MemoryStore();
    const workspace = new FakeWorkspace();
    const ids = new FakeIds();
    const unreadable = task({
      id: TaskIdSchema.parse("task_unreadable_history"),
      status: "preparing",
      workspace: null,
      plan: null,
    });
    const resumable = task({
      id: TaskIdSchema.parse("task_resumable_history"),
      status: "preparing",
      workspace: null,
      plan: null,
    });
    store.add(unreadable);
    store.add(resumable);
    for (const current of [unreadable, resumable]) {
      await store.append({
        id: ids.eventId(),
        taskId: current.id,
        type: "task.claimed",
        actor: "system",
        agentRunId: null,
        revision: 0,
        occurredAt: CLAIMED_AT,
        payload: null,
      });
      await store.append({
        id: ids.eventId(),
        taskId: current.id,
        type: "agent.started",
        actor: "system",
        agentRunId: null,
        revision: 0,
        occurredAt: "2026-09-27T09:00:10.000Z",
        payload: null,
      });
    }
    const listForTask = store.listForTask.bind(store);
    store.listForTask = (taskId, afterSequence, limit) =>
      taskId === unreadable.id
        ? Promise.reject(new Error("corrupt event history"))
        : listForTask(taskId, afterSequence, limit);

    const report = await new StartupReconciler({
      tasks: store,
      events: store,
      runs: store,
      workspace,
      clock: new FakeClock(RESTARTED_AT),
      ids,
    }).reconcileInterruptedTasks();

    expect(report.blocked).toEqual([unreadable.id]);
    expect(report.resumed.map((entry) => entry.taskId)).toEqual([resumable.id]);
    expect((await store.findById(unreadable.id))?.failure?.code).toBe(
      "persistence_error",
    );
    expect((await store.findById(resumable.id))?.status).toBe("preparing");
    expect(store.eventTypes(unreadable.id).at(-1)).toBe("task.recovered");
    expect(store.eventTypes(resumable.id).at(-1)).toBe("task.resumed");
  });

  it("cancels an interrupted task whose cancellation was requested", async () => {
    const f = fixture("executing", { cancellationRequestedAt: NOW });
    await claimed(f);

    const report = await f.reconcile();

    expect(report.cancelled).toEqual([f.current.id]);
    expect((await f.store.findById(f.current.id))?.status).toBe("cancelled");
    expect(lastEvent(f)?.type).toBe("task.cancelled");
  });
});

interface ResumeHarness {
  store: MemoryStore;
  verification: FakeVerification;
  calls: string[];
  run: (resume: TaskResumeState) => Promise<Task>;
}

describe("TaskWorkflow resume", () => {
  function resumeHarness(status: TaskStatus, revisionCount = 0): ResumeHarness {
    const store = new MemoryStore();
    const workspace = new FakeWorkspace();
    const verification = new FakeVerification();
    const calls: string[] = [];
    const current = task({
      status,
      workspace: workspace.workspace,
      plan,
      revisionCount,
    });
    store.add(current);
    const runtime: TaskRuntime = {
      roles: {
        planner: { provider: "fake-cloud", model: "planner-model" },
        worker: { provider: "fake-local", model: "worker-model" },
        reviewer: { provider: "fake-cloud", model: "reviewer-model" },
      },
      planner: {
        createPlan: () => {
          calls.push("plan");
          return Promise.resolve(plan);
        },
      },
      worker: {
        execute: (): Promise<WorkerResult> => {
          calls.push("execute");
          return Promise.resolve({
            summary: "Work",
            modelTurns: 1,
            toolCalls: 0,
          });
        },
        repair: (input: WorkerRepairInput): Promise<WorkerResult> => {
          calls.push(`repair:${input.feedback.source}`);
          return Promise.resolve({
            summary: "Repaired",
            modelTurns: 1,
            toolCalls: 0,
          });
        },
      },
      reviewer: {
        review: (input) => {
          calls.push(`review:${input.workerSummary}`);
          return Promise.resolve(approved);
        },
      },
      verification,
    };
    const workflow = new TaskWorkflow({
      tasks: store,
      events: store,
      runs: store,
      workspace,
      runtimeFactory: () => runtime,
      repositoryContext: { collect: () => Promise.resolve("context") },
      diffProvider: { capture: () => Promise.resolve("diff") },
      clock: new FakeClock(),
      ids: new FakeIds(),
    });
    return {
      store,
      verification,
      calls,
      run: (resume: TaskResumeState) =>
        workflow.run(current, {
          signal: new AbortController().signal,
          deadlineAt: "2026-09-27T10:01:00.000Z",
          resume,
        }),
    };
  }

  it("resumes reviewing without replanning, re-executing, or re-verifying", async () => {
    const h = resumeHarness("reviewing");

    const finished = await h.run({
      workerSummary: "Saved summary",
      evidence: evidence(true),
      feedback: null,
    });

    expect(finished.status).toBe("completed");
    expect(finished.result?.workerSummary).toBe("Saved summary");
    expect(h.calls).toEqual(["review:Saved summary"]);
    expect(h.verification.calls).toHaveLength(0);
  });

  it("reuses saved verifying evidence instead of running commands again", async () => {
    const h = resumeHarness("verifying");

    const finished = await h.run({
      workerSummary: "Saved summary",
      evidence: evidence(true),
      feedback: null,
    });

    expect(finished.status).toBe("completed");
    expect(h.verification.calls).toHaveLength(0);
    expect(h.store.verificationRuns).toHaveLength(0);
  });

  it("follows the repair path when reused verifying evidence failed", async () => {
    const h = resumeHarness("verifying");

    const finished = await h.run({
      workerSummary: "Saved summary",
      evidence: evidence(false),
      feedback: null,
    });

    expect(finished.status).toBe("completed");
    expect(finished.revisionCount).toBe(1);
    expect(h.calls).toEqual(["repair:verification", "review:Repaired"]);
    expect(h.verification.calls).toHaveLength(1);
  });

  it("restarts an interrupted repair turn with persisted feedback", async () => {
    const h = resumeHarness("revising", 1);

    const finished = await h.run({
      workerSummary: null,
      evidence: null,
      feedback: { source: "reviewer", review: rejected },
    });

    expect(finished.status).toBe("completed");
    expect(h.calls).toEqual(["repair:reviewer", "review:Repaired"]);
  });
});

describe("SingleConcurrencyTaskRunner resume", () => {
  it("runs resume entries before queued tasks with their remaining time", async () => {
    const store = new MemoryStore();
    const interrupted = task({
      id: TaskIdSchema.parse("task_interrupted"),
      status: "executing",
      plan,
      workspace: new FakeWorkspace().workspace,
    });
    const stale = task({
      id: TaskIdSchema.parse("task_stale"),
      status: "blocked",
    });
    store.add(interrupted);
    store.add(stale);
    store.add(
      task({ id: TaskIdSchema.parse("task_queued"), status: "queued" }),
    );
    const runs: { id: string; options: TaskWorkflowRunOptions }[] = [];
    const workflow: TaskWorkflowRunner = {
      run: (current, options) => {
        runs.push({ id: current.id, options });
        return Promise.resolve(current);
      },
    };
    const state: TaskResumeState = {
      workerSummary: null,
      evidence: null,
      feedback: null,
    };
    const runner = new SingleConcurrencyTaskRunner({
      tasks: store,
      workflow,
      clock: new FakeClock(),
      ids: new FakeIds(),
      cancellations: new ActiveTaskRegistry(),
    });
    runner.resume([
      { taskId: stale.id, status: "executing", remainingMs: 1_000, state },
      {
        taskId: interrupted.id,
        status: "executing",
        remainingMs: 5_000,
        state,
      },
    ]);

    await runner.runNext();
    await runner.runNext();

    expect(runs.map((run) => run.id)).toEqual([
      "task_interrupted",
      "task_queued",
    ]);
    expect(runs[0]?.options.deadlineAt).toBe("2026-09-27T10:00:05.000Z");
    expect(runs[0]?.options.resume).toBe(state);
    expect(runs[1]?.options.resume).toBeUndefined();
  });
});
