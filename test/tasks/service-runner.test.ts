import { describe, expect, it } from "vitest";

import {
  ActiveTaskRegistry,
  SingleConcurrencyTaskRunner,
  StartupReconciler,
  TaskService,
  type TaskWorkflowRunOptions,
  type TaskWorkflowRunner,
} from "../../src/application/index.js";
import { TaskIdSchema, TaskSchema, type Task } from "../../src/domain/index.js";
import {
  FakeClock,
  FakeIds,
  FakeWorkspace,
  MemoryStore,
  NOW,
  task,
} from "./fakes.js";

function queued(id: string, createdAt = NOW): Task {
  return TaskSchema.parse({
    ...task(),
    id,
    status: "queued",
    createdAt,
    updatedAt: createdAt,
  });
}

function service(
  store: MemoryStore,
  cancellations = new ActiveTaskRegistry(),
): TaskService {
  const base = task();
  return new TaskService({
    tasks: store,
    events: store,
    clock: new FakeClock(),
    ids: new FakeIds(),
    cancellations,
    configuration: {
      defaultBudgets: base.budgets,
      policyFor: (root) => (root === "/repo" ? base.policy : null),
    },
  });
}

describe("TaskService", () => {
  it("snapshots exact policy and default or supplied budgets and reads events", async () => {
    const store = new MemoryStore();
    const base = task();
    const tasks = service(store);

    const created = await tasks.createTask({
      objective: "  Do work  ",
      repositoryRoot: "/repo",
      baseRef: "main",
    });
    const supplied = await tasks.createTask({
      objective: "Other work",
      repositoryRoot: "/repo",
      budgets: { ...base.budgets, maxRevisions: 1 },
    });

    expect(created.objective).toBe("Do work");
    expect(created.policy).toEqual(base.policy);
    expect(created.budgets).toEqual(base.budgets);
    expect(supplied.budgets.maxRevisions).toBe(1);
    expect(
      (await tasks.listEvents({ taskId: created.id })).events,
    ).toMatchObject([{ type: "task.created", sequence: 1 }]);
    await expect(
      tasks.createTask({ objective: "x", repositoryRoot: "/elsewhere" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      tasks.getTask(TaskIdSchema.parse("task_missing")),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("persists cancellation idempotently and aborts an active controller", async () => {
    const store = new MemoryStore();
    const current = queued("task_cancel");
    store.add(current);
    const cancellations = new ActiveTaskRegistry();
    const controller = new AbortController();
    cancellations.register(current.id, controller);
    const tasks = service(store, cancellations);

    await tasks.cancelTask(current.id);
    await tasks.cancelTask(current.id);

    expect(controller.signal.aborted).toBe(true);
    expect(store.eventTypes(current.id)).toEqual(["task.cancel_requested"]);
  });
});

describe("StartupReconciler", () => {
  it("blocks every active status when resume is disabled and leaves queued and terminal tasks unchanged", async () => {
    const store = new MemoryStore();
    const active = [
      "preparing",
      "planning",
      "executing",
      "verifying",
      "reviewing",
      "revising",
    ] as const;
    const ids = active.map((status, index) => {
      const id = TaskIdSchema.parse(`task_active_${String(index)}`);
      store.add(task({ id, status }));
      return id;
    });
    store.add(queued("task_queued"));
    const blocked = task({
      id: TaskIdSchema.parse("task_blocked"),
      status: "blocked",
    });
    store.add(blocked);

    const report = await new StartupReconciler({
      tasks: store,
      events: store,
      runs: store,
      workspace: new FakeWorkspace(),
      clock: new FakeClock(),
      ids: new FakeIds(),
      maxResumeAttempts: 0,
    }).reconcileInterruptedTasks();

    expect(report.blocked).toEqual(ids);
    expect(report.resumed).toEqual([]);
    expect(
      (await store.findById(TaskIdSchema.parse("task_queued")))?.status,
    ).toBe("queued");
    expect((await store.findById(blocked.id))?.status).toBe("blocked");
    for (const id of ids) {
      expect((await store.findById(id))?.status).toBe("blocked");
      expect(store.eventTypes(id)).toEqual(["task.recovered"]);
    }
  });
});

describe("SingleConcurrencyTaskRunner", () => {
  it("cancels queued intent without invoking the workflow", async () => {
    const store = new MemoryStore();
    const current = TaskSchema.parse({
      ...queued("task_queued_cancel"),
      cancellationRequestedAt: NOW,
    });
    store.add(current);
    let called = false;
    const workflow: TaskWorkflowRunner = {
      run: (): Promise<Task> => {
        called = true;
        return Promise.resolve(current);
      },
    };
    const runner = new SingleConcurrencyTaskRunner({
      tasks: store,
      workflow,
      clock: new FakeClock(),
      ids: new FakeIds(),
      cancellations: new ActiveTaskRegistry(),
    });

    expect(await runner.runNext()).toBe(true);
    expect((await store.findById(current.id))?.status).toBe("cancelled");
    expect(called).toBe(false);
  });

  it("runs tasks in queue order without overlap and fixes each deadline at claim", async () => {
    const store = new MemoryStore();
    const clock = new FakeClock();
    const first = queued("task_first", "2026-09-27T09:00:00.000Z");
    const second = queued("task_second", "2026-09-27T09:01:00.000Z");
    store.add(second);
    store.add(first);

    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const calls: { id: string; deadlineAt: string }[] = [];
    const workflow: TaskWorkflowRunner = {
      run: (claimed: Task, options: TaskWorkflowRunOptions): Promise<Task> => {
        calls.push({ id: claimed.id, deadlineAt: options.deadlineAt });
        markStarted();
        const proceed = claimed.id === first.id ? gate : Promise.resolve();
        return proceed.then(() => {
          const now = clock.now();
          return store.transition({
            taskId: claimed.id,
            expectedStatus: "preparing",
            nextStatus: "blocked",
            updatedAt: now,
            mutation: {},
            event: {
              id: new FakeIds().eventId(),
              taskId: claimed.id,
              type: "task.blocked",
              actor: "system",
              agentRunId: null,
              revision: 0,
              occurredAt: now,
              payload: null,
            },
          });
        });
      },
    };
    const runner = new SingleConcurrencyTaskRunner({
      tasks: store,
      workflow,
      clock,
      ids: new FakeIds(),
      cancellations: new ActiveTaskRegistry(),
    });

    const running = runner.runNext();
    expect(await runner.runNext()).toBe(false);
    await started;
    expect(calls.map((call) => call.id)).toEqual([first.id]);
    release();
    expect(await running).toBe(true);
    await runner.drain();
    expect(calls.map((call) => call.id)).toEqual([first.id, second.id]);
    expect(calls.map((call) => call.deadlineAt)).toEqual([
      "2026-09-27T10:01:00.000Z",
      "2026-09-27T10:01:00.000Z",
    ]);
  });
});
