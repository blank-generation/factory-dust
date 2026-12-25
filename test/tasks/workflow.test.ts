import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  FactoryError,
  ReviewResultSchema,
  TaskPlanSchema,
  type ReviewResult,
  type Task,
} from "../../src/domain/index.js";
import {
  TaskWorkflow,
  type DiffProvider,
  type PlannerInput,
  type RepositoryContextCollector,
  type ReviewerInput,
  type TaskRuntime,
  type WorkerRepairInput,
  type WorkerResult,
} from "../../src/application/index.js";
import {
  FakeClock,
  FakeIds,
  FakeVerification,
  FakeWorkspace,
  HASH_A,
  HASH_B,
  MemoryStore,
  task,
} from "./fakes.js";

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

const repositoryContext: RepositoryContextCollector = {
  collect: (): Promise<string> => Promise.resolve("repository context"),
};

interface HarnessOptions {
  verification?: boolean[];
  reviews?: ReviewResult[];
  snapshots?: string[];
  maxRevisions?: number;
  diff?: string;
  plannerError?: FactoryError;
  workerError?: FactoryError;
}

interface Harness {
  current: Task;
  store: MemoryStore;
  workspace: FakeWorkspace;
  verification: FakeVerification;
  workerCalls: string[];
  reviewCalls: ReviewerInput[];
  plannerBudgets: unknown[];
  diff: string;
  run: (signal?: AbortSignal) => Promise<Task>;
}

function harness(options: HarnessOptions = {}): Harness {
  const store = new MemoryStore();
  const clock = new FakeClock();
  const ids = new FakeIds();
  const workspace = new FakeWorkspace();
  workspace.snapshots = [...(options.snapshots ?? [])];
  const verification = new FakeVerification();
  verification.outcomes = [...(options.verification ?? [])];
  const reviews = [...(options.reviews ?? [approved])];
  const workerCalls: string[] = [];
  const reviewCalls: ReviewerInput[] = [];
  const plannerBudgets: unknown[] = [];
  const current = task({
    budgets: { ...task().budgets, maxRevisions: options.maxRevisions ?? 2 },
  });
  store.add(current);

  const runtime: TaskRuntime = {
    roles: {
      planner: { provider: "fake-cloud", model: "planner-model" },
      worker: { provider: "fake-local", model: "worker-model" },
      reviewer: { provider: "fake-cloud", model: "reviewer-model" },
    },
    planner: {
      createPlan: (input: PlannerInput): Promise<TaskPlanLike> => {
        plannerBudgets.push(input.budgets);
        return options.plannerError === undefined
          ? Promise.resolve(plan)
          : Promise.reject(options.plannerError);
      },
    },
    worker: {
      execute: (): Promise<WorkerResult> => {
        if (options.workerError !== undefined) {
          return Promise.reject(options.workerError);
        }
        workerCalls.push("execute");
        return Promise.resolve({
          summary: "Initial work",
          modelTurns: 1,
          toolCalls: 0,
        });
      },
      repair: (input: WorkerRepairInput): Promise<WorkerResult> => {
        workerCalls.push(`repair:${input.feedback.source}`);
        return Promise.resolve({
          summary: "Repaired work",
          modelTurns: 1,
          toolCalls: 0,
        });
      },
    },
    reviewer: {
      review: (input: ReviewerInput): Promise<ReviewResult> => {
        reviewCalls.push(input);
        return Promise.resolve(reviews.shift() ?? approved);
      },
    },
    verification,
  };

  const diff = options.diff ?? "diff --git a/a.ts b/a.ts\n+change\n";
  const diffProvider: DiffProvider = {
    capture: (): Promise<string> => Promise.resolve(diff),
  };

  const workflow = new TaskWorkflow({
    tasks: store,
    events: store,
    runs: store,
    workspace,
    runtimeFactory: () => runtime,
    repositoryContext,
    diffProvider,
    clock,
    ids,
  });

  return {
    current,
    store,
    workspace,
    verification,
    workerCalls,
    reviewCalls,
    plannerBudgets,
    diff,
    run: (signal = new AbortController().signal) =>
      workflow.run(current, {
        signal,
        deadlineAt: "2026-09-27T10:01:00.000Z",
      }),
  };
}

type TaskPlanLike = typeof plan;

describe("TaskWorkflow", () => {
  it("completes with ordered events, persisted evidence, and the exact reviewed diff hash", async () => {
    const test = harness({ diff: "line one\nline two\n" });

    const result = await test.run();

    expect(result.status).toBe("completed");
    expect(result.result?.diffHash).toBe(
      createHash("sha256").update(test.diff, "utf8").digest("hex"),
    );
    expect(result.result?.snapshotHash).toBe(HASH_A);
    expect(test.store.verificationRuns).toHaveLength(1);
    expect(test.store.agentRuns.map((run) => [run.role, run.status])).toEqual([
      ["planner", "completed"],
      ["worker", "completed"],
      ["reviewer", "completed"],
    ]);
    expect(test.store.eventTypes(result.id)).toEqual([
      "workspace.prepared",
      "agent.started",
      "plan.created",
      "agent.started",
      "agent.completed",
      "verification.started",
      "verification.completed",
      "agent.started",
      "task.completed",
    ]);
    expect(test.reviewCalls[0]).toMatchObject({ completeDiff: test.diff });
  });

  it("repairs failed verification before calling the reviewer", async () => {
    const test = harness({ verification: [false, true] });

    const result = await test.run();

    expect(result.status).toBe("completed");
    expect(result.revisionCount).toBe(1);
    expect(test.workerCalls).toEqual(["execute", "repair:verification"]);
    expect(test.reviewCalls).toHaveLength(1);
    expect(test.store.verificationRuns).toHaveLength(2);
  });

  it("repairs reviewer rejection and verifies and reviews the final repair", async () => {
    const test = harness({ reviews: [rejected, approved] });

    const result = await test.run();

    expect(result.status).toBe("completed");
    expect(result.revisionCount).toBe(1);
    expect(test.workerCalls).toEqual(["execute", "repair:reviewer"]);
    expect(test.store.verificationRuns).toHaveLength(2);
    expect(test.reviewCalls).toHaveLength(2);
  });

  it("blocks without repair or review when maxRevisions is zero", async () => {
    const test = harness({ verification: [false], maxRevisions: 0 });

    const result = await test.run();

    expect(result.status).toBe("blocked");
    expect(result.failure?.code).toBe("budget_exhausted");
    expect(test.workerCalls).toEqual(["execute"]);
    expect(test.reviewCalls).toHaveLength(0);
  });

  it("treats verification-time workspace mutation as repairable evidence", async () => {
    const test = harness({
      snapshots: [HASH_A, HASH_B, HASH_B, HASH_B, HASH_B, HASH_B],
      verification: [true, true],
    });

    const result = await test.run();

    expect(result.status).toBe("completed");
    expect(test.workerCalls).toEqual(["execute", "repair:verification"]);
    const evidence = test.store.verificationRuns[0]?.evidence;
    expect(evidence?.passed).toBe(false);
    expect(evidence?.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "snapshot_stable", exitCode: 1 }),
      ]),
    );
  });

  it("blocks on snapshot mutation when no repair remains", async () => {
    const test = harness({ snapshots: [HASH_A, HASH_B], maxRevisions: 0 });
    expect((await test.run()).status).toBe("blocked");
    expect(test.reviewCalls).toHaveLength(0);
  });

  it("refuses completion when the workspace changes during review", async () => {
    const test = harness({ snapshots: [HASH_A, HASH_A, HASH_A, HASH_B] });
    const result = await test.run();
    expect(result.status).toBe("failed");
    expect(result.failure?.code).toBe("workspace_error");
    expect(result.result).toBeNull();
  });

  it("runs every snapshotted command and uses task-specific budgets", async () => {
    const store = new MemoryStore();
    const base = task();
    const baseCommand = base.policy.verificationCommands[0];
    if (baseCommand === undefined) {
      throw new FactoryError({
        code: "internal_error",
        message: "missing command",
        retryable: false,
        details: null,
      });
    }
    const current = task({
      policy: {
        ...base.policy,
        verificationCommands: [
          ...base.policy.verificationCommands,
          { ...baseCommand, name: "lint", args: ["lint"] },
        ],
      },
      budgets: { ...base.budgets, maxModelTurnsPerRole: 7 },
    });
    store.add(current);
    const verification = new FakeVerification();
    const budgetSeen: unknown[] = [];
    const workspace = new FakeWorkspace();
    const workflow = new TaskWorkflow({
      tasks: store,
      events: store,
      runs: store,
      workspace,
      runtimeFactory: () => ({
        roles: {
          planner: { provider: "p", model: "p" },
          worker: { provider: "p", model: "w" },
          reviewer: { provider: "p", model: "r" },
        },
        planner: {
          createPlan: (input: PlannerInput): Promise<TaskPlanLike> => {
            budgetSeen.push(input.budgets);
            return Promise.resolve(plan);
          },
        },
        worker: {
          execute: (input): Promise<WorkerResult> => {
            budgetSeen.push(input.budgets);
            return Promise.resolve({
              summary: "done",
              modelTurns: 1,
              toolCalls: 0,
            });
          },
          repair: (): Promise<WorkerResult> =>
            Promise.reject(
              new FactoryError({
                code: "internal_error",
                message: "unused",
                retryable: false,
                details: null,
              }),
            ),
        },
        reviewer: {
          review: (input: ReviewerInput): Promise<ReviewResult> => {
            budgetSeen.push(input.budgets);
            return Promise.resolve(approved);
          },
        },
        verification,
      }),
      repositoryContext,
      diffProvider: { capture: (): Promise<string> => Promise.resolve("diff") },
      clock: new FakeClock(),
      ids: new FakeIds(),
    });

    const result = await workflow.run(current, {
      signal: new AbortController().signal,
      deadlineAt: "2026-09-27T10:01:00.000Z",
    });

    expect(result.status).toBe("completed");
    expect(verification.calls.map((call) => call.commandNames)).toEqual([
      ["test", "lint"],
    ]);
    expect(budgetSeen).toHaveLength(3);
    expect(budgetSeen).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ maxModelTurnsPerRole: 7 }),
      ]),
    );
    expect(workspace.captureBudgets.length).toBeGreaterThan(0);
    expect(workspace.captureBudgets).toEqual(
      workspace.captureBudgets.map(() => current.budgets),
    );
  });

  it.each<[string, FactoryError, string]>([
    [
      "malformed model output",
      new FactoryError({
        code: "malformed_model_output",
        message: "bad model output",
        retryable: false,
        details: null,
      }),
      "failed",
    ],
    [
      "budget exhaustion",
      new FactoryError({
        code: "budget_exhausted",
        message: "budget",
        retryable: false,
        details: null,
      }),
      "blocked",
    ],
    [
      "model timeout",
      new FactoryError({
        code: "timeout",
        message: "timed out",
        retryable: true,
        details: null,
      }),
      "failed",
    ],
    [
      "provider failure",
      new FactoryError({
        code: "provider_error",
        message: "provider failed",
        retryable: true,
        details: null,
      }),
      "failed",
    ],
  ])("maps %s to %s", async (_name, plannerError, status) => {
    const result = await harness({ plannerError }).run();
    expect(result.status).toBe(status);
  });

  it("cancels active work through the shared abort signal", async () => {
    const controller = new AbortController();
    const test = harness({
      workerError: new FactoryError({
        code: "cancelled",
        message: "cancelled",
        retryable: false,
        details: null,
      }),
    });
    const result = await test.run(controller.signal);
    expect(result.status).toBe("cancelled");
    expect(test.store.agentRuns.at(-1)?.status).toBe("cancelled");
  });
});
