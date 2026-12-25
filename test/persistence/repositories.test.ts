import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  AgentRunSchema,
  NewFactoryEventSchema,
  TaskSchema,
  ToolCallRecordSchema,
  type AgentRun,
  type FactoryEventType,
  type FactoryError,
  type NewFactoryEvent,
  type Task,
  type TaskStatus,
} from "../../src/domain/index.js";
import {
  createPersistenceRepositories,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../../src/adapters/persistence/index.js";
import {
  LATER,
  NOW,
  passingVerification,
  queuedTask,
} from "../fixtures/domain.js";

const tempDirectories: string[] = [];
const openDatabases: PersistenceDatabase[] = [];

function openTestDatabase(): PersistenceDatabase {
  const directory = mkdtempSync(join(tmpdir(), "factory-persistence-"));
  tempDirectories.push(directory);
  const database = openPersistenceDatabase(join(directory, "factory.db"));
  openDatabases.push(database);
  return database;
}

function event(
  id: string,
  taskId: Task["id"] = queuedTask().id,
  type: FactoryEventType = "task.created",
): NewFactoryEvent {
  return NewFactoryEventSchema.parse({
    id,
    taskId,
    type,
    actor: "system",
    agentRunId: null,
    revision: 0,
    occurredAt: NOW,
    payload: null,
  });
}

function taskWith(id: string, createdAt = NOW): Task {
  return TaskSchema.parse({
    ...queuedTask(),
    id,
    createdAt,
    updatedAt: createdAt,
  });
}

async function expectFactoryError(
  promise: Promise<unknown>,
  code: FactoryError["code"],
): Promise<void> {
  await expect(promise).rejects.toMatchObject({
    name: "FactoryError",
    code,
  });
}

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("SQLite initialization", () => {
  it("migrates an empty database and configures connection safety", () => {
    const database = openTestDatabase();
    const tables = database.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all()
      .map((row) => (row as { name: string }).name);

    expect(tables).toEqual(
      expect.arrayContaining([
        "tasks",
        "task_events",
        "agent_runs",
        "tool_calls",
        "verification_runs",
      ]),
    );
    expect(database.sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(database.sqlite.pragma("journal_mode", { simple: true })).toBe(
      "wal",
    );
    expect(database.sqlite.pragma("busy_timeout", { simple: true })).toBe(
      5_000,
    );
  });

  it("does not reapply an already recorded migration", () => {
    const directory = mkdtempSync(join(tmpdir(), "factory-persistence-"));
    tempDirectories.push(directory);
    const filename = join(directory, "factory.db");
    openPersistenceDatabase(filename).close();
    const reopened = openPersistenceDatabase(filename);
    openDatabases.push(reopened);

    expect(
      reopened.sqlite
        .prepare("SELECT COUNT(*) AS count FROM factory_migrations")
        .get(),
    ).toEqual({ count: 1 });
  });
});

describe("task and event repositories", () => {
  it("creates, reads, queues, and transitions tasks with events", async () => {
    const database = openTestDatabase();
    const { taskRepository, eventRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();

    await taskRepository.create(task, event("event_01"));
    expect(await taskRepository.findById(task.id)).toEqual(task);
    expect(await taskRepository.findNextQueued()).toEqual(task);

    const transitioned = await taskRepository.transition({
      taskId: task.id,
      expectedStatus: "queued",
      nextStatus: "preparing",
      updatedAt: LATER,
      mutation: {},
      event: event("event_02", task.id, "task.claimed"),
    });

    expect(transitioned.status).toBe("preparing");
    expect(await taskRepository.findNextQueued()).toBeNull();
    expect(
      (await eventRepository.listForTask(task.id, null, 10)).events,
    ).toHaveLength(2);
  });

  it("lists most recent tasks first with a bounded limit", async () => {
    const database = openTestDatabase();
    const { taskRepository } = createPersistenceRepositories(database);
    const first = taskWith("task_first", "2026-09-27T00:00:00.000Z");
    const second = taskWith("task_second", "2026-09-27T00:01:00.000Z");
    await taskRepository.create(first, event("event_01", first.id));
    await taskRepository.create(second, event("event_02", second.id));

    expect((await taskRepository.listRecent(10)).map(({ id }) => id)).toEqual([
      "task_second",
      "task_first",
    ]);
    expect((await taskRepository.listRecent(1)).map(({ id }) => id)).toEqual([
      "task_second",
    ]);
  });

  it("pages events in deterministic per-task sequence order", async () => {
    const database = openTestDatabase();
    const { taskRepository, eventRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));
    await eventRepository.append(event("event_03", task.id, "agent.started"));
    await eventRepository.append(event("event_02", task.id, "agent.completed"));

    const first = await eventRepository.listForTask(task.id, null, 2);
    expect(first.events.map(({ id, sequence }) => ({ id, sequence }))).toEqual([
      { id: "event_01", sequence: 1 },
      { id: "event_03", sequence: 2 },
    ]);
    expect(first.nextSequence).toBe(2);

    const second = await eventRepository.listForTask(
      task.id,
      first.nextSequence,
      2,
    );
    expect(second.events.map(({ id, sequence }) => ({ id, sequence }))).toEqual(
      [{ id: "event_02", sequence: 3 }],
    );
    expect(second.nextSequence).toBeNull();
  });

  it("rolls back a transition when its event cannot be inserted", async () => {
    const database = openTestDatabase();
    const { taskRepository, eventRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));

    await expectFactoryError(
      taskRepository.transition({
        taskId: task.id,
        expectedStatus: "queued",
        nextStatus: "preparing",
        updatedAt: LATER,
        mutation: {},
        event: event("event_01", task.id, "task.claimed"),
      }),
      "conflict",
    );

    expect((await taskRepository.findById(task.id))?.status).toBe("queued");
    expect(
      (await eventRepository.listForTask(task.id, null, 10)).events,
    ).toHaveLength(1);
  });

  it("rolls back task creation when its event cannot be inserted", async () => {
    const database = openTestDatabase();
    const { taskRepository } = createPersistenceRepositories(database);
    const first = queuedTask();
    const second = taskWith("task_second");
    await taskRepository.create(first, event("event_01"));

    await expectFactoryError(
      taskRepository.create(second, event("event_01", second.id)),
      "conflict",
    );
    expect(await taskRepository.findById(second.id)).toBeNull();
  });

  it("persists cancellation intent and its event atomically and idempotently", async () => {
    const database = openTestDatabase();
    const { taskRepository, eventRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));
    const cancellationEvent = event(
      "event_cancel_request",
      task.id,
      "task.cancel_requested",
    );

    const requested = await taskRepository.requestCancellation({
      taskId: task.id,
      requestedAt: NOW,
      event: cancellationEvent,
    });
    expect(requested.cancellationRequestedAt).toBe(NOW);

    const repeated = await taskRepository.requestCancellation({
      taskId: task.id,
      requestedAt: NOW,
      event: event("event_cancel_repeat", task.id, "task.cancel_requested"),
    });
    expect(repeated.cancellationRequestedAt).toBe(NOW);
    expect(
      (await eventRepository.listForTask(task.id, null, 10)).events.map(
        ({ type }) => type,
      ),
    ).toEqual(["task.created", "task.cancel_requested"]);
  });

  it("rejects lifecycle events through the general event repository", async () => {
    const database = openTestDatabase();
    const { taskRepository, eventRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));

    await expectFactoryError(
      eventRepository.append(event("event_plan", task.id, "plan.created")),
      "invalid_input",
    );
  });

  it("preserves stale-status and invalid-transition meanings", async () => {
    const database = openTestDatabase();
    const { taskRepository } = createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));

    await expectFactoryError(
      taskRepository.transition({
        taskId: task.id,
        expectedStatus: "planning",
        nextStatus: "executing",
        updatedAt: LATER,
        mutation: {},
        event: event("event_02", task.id, "plan.created"),
      }),
      "conflict",
    );
    await expectFactoryError(
      taskRepository.transition({
        taskId: task.id,
        expectedStatus: "queued",
        nextStatus: "completed",
        updatedAt: LATER,
        mutation: {},
        event: event("event_03", task.id, "task.completed"),
      }),
      "invalid_transition",
    );
  });

  it("returns only tasks in interrupted statuses", async () => {
    const database = openTestDatabase();
    const { taskRepository } = createPersistenceRepositories(database);
    const statuses: TaskStatus[] = ["preparing", "planning", "executing"];

    for (const [index, status] of statuses.entries()) {
      const suffix = index.toString();
      const task = taskWith(`task_active_${suffix}`);
      await taskRepository.create(
        task,
        event(`event_active_${suffix}`, task.id),
      );
      await taskRepository.transition({
        taskId: task.id,
        expectedStatus: "queued",
        nextStatus: "preparing",
        updatedAt: LATER,
        mutation: {},
        event: event(`event_claim_${suffix}`, task.id, "task.claimed"),
      });
      if (status === "planning") {
        await taskRepository.transition({
          taskId: task.id,
          expectedStatus: "preparing",
          nextStatus: "planning",
          updatedAt: LATER,
          mutation: {},
          event: event(
            `event_workspace_${suffix}`,
            task.id,
            "workspace.prepared",
          ),
        });
      }
      if (status === "executing") {
        await taskRepository.transition({
          taskId: task.id,
          expectedStatus: "preparing",
          nextStatus: "planning",
          updatedAt: LATER,
          mutation: {},
          event: event(
            `event_workspace_${suffix}`,
            task.id,
            "workspace.prepared",
          ),
        });
        await taskRepository.transition({
          taskId: task.id,
          expectedStatus: "planning",
          nextStatus: "executing",
          updatedAt: LATER,
          mutation: {
            plan: {
              summary: "Implement the requested change.",
              steps: [{ id: "implement", description: "Implement it." }],
              acceptanceCriteria: ["Tests pass"],
            },
          },
          event: event(`event_plan_${suffix}`, task.id, "plan.created"),
        });
      }
    }

    const interrupted = await taskRepository.findByStatuses([
      "preparing",
      "planning",
      "executing",
      "verifying",
      "reviewing",
      "revising",
    ]);
    expect(interrupted.map(({ status }) => status).sort()).toEqual([
      "executing",
      "planning",
      "preparing",
    ]);
  });

  it("rejects invalid persisted JSON", async () => {
    const database = openTestDatabase();
    const { taskRepository } = createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));
    database.sqlite
      .prepare("UPDATE tasks SET policy_json = ? WHERE id = ?")
      .run("{not-json", task.id);

    await expectFactoryError(
      taskRepository.findById(task.id),
      "persistence_error",
    );
  });

  it("enforces foreign keys and maps duplicate IDs to conflicts", async () => {
    const database = openTestDatabase();
    const { taskRepository, eventRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));

    await expectFactoryError(
      taskRepository.create(task, event("event_duplicate")),
      "conflict",
    );
    await expectFactoryError(
      eventRepository.append(
        event("event_orphan", taskWith("task_missing").id, "agent.started"),
      ),
      "conflict",
    );
  });
});

describe("run repository", () => {
  it("stores and updates agent, tool, and verification records", async () => {
    const database = openTestDatabase();
    const { taskRepository, runRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();
    await taskRepository.create(task, event("event_01"));

    const run = AgentRunSchema.parse({
      id: "run_01",
      taskId: task.id,
      role: "worker",
      provider: "local",
      model: "test-model",
      status: "running",
      revision: 0,
      input: { objective: task.objective },
      output: null,
      usage: null,
      error: null,
      startedAt: NOW,
      completedAt: null,
    });
    await runRepository.createAgentRun(run);
    await runRepository.updateAgentRun(run.id, {
      status: "completed",
      output: { summary: "Implemented" },
      usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 0 },
      error: null,
      completedAt: LATER,
    });

    const call = ToolCallRecordSchema.parse({
      id: "tool_01",
      taskId: task.id,
      agentRunId: run.id,
      tool: "read_file",
      status: "running",
      input: { path: "src/index.ts" },
      output: null,
      error: null,
      startedAt: NOW,
      completedAt: null,
    });
    await runRepository.createToolCall(call);
    await runRepository.updateToolCall(call.id, {
      status: "completed",
      output: { content: "source" },
      error: null,
      completedAt: LATER,
    });

    const verification = {
      taskId: task.id,
      revision: 0,
      evidence: passingVerification(),
    };
    await runRepository.saveVerificationRun(verification);

    expect(
      database.sqlite
        .prepare("SELECT status, output_json FROM agent_runs WHERE id = ?")
        .get(run.id),
    ).toEqual({
      status: "completed",
      output_json: '{"summary":"Implemented"}',
    });
    expect(
      database.sqlite
        .prepare("SELECT status, output_json FROM tool_calls WHERE id = ?")
        .get(call.id),
    ).toEqual({ status: "completed", output_json: '{"content":"source"}' });
    expect(
      database.sqlite
        .prepare("SELECT evidence_json FROM verification_runs WHERE id = ?")
        .get(verification.evidence.id),
    ).toEqual({ evidence_json: JSON.stringify(verification.evidence) });

    await expectFactoryError(runRepository.createAgentRun(run), "conflict");
    await expectFactoryError(
      runRepository.saveVerificationRun(verification),
      "conflict",
    );
  });

  it("finds the latest role run and revision evidence, and interrupts running records", async () => {
    const database = openTestDatabase();
    const { taskRepository, runRepository } =
      createPersistenceRepositories(database);
    const task = queuedTask();
    const other = taskWith("task_other");
    await taskRepository.create(task, event("event_01"));
    await taskRepository.create(other, event("event_02", other.id));
    const run = (
      id: string,
      taskId: Task["id"],
      status: "running" | "completed",
      startedAt = NOW,
    ): AgentRun =>
      AgentRunSchema.parse({
        id,
        taskId,
        role: "worker",
        provider: "local",
        model: "test-model",
        status,
        revision: 0,
        input: null,
        output: status === "completed" ? id : null,
        usage: null,
        error: null,
        startedAt,
        completedAt: status === "completed" ? LATER : null,
      });
    await runRepository.createAgentRun(run("run_01", task.id, "completed"));
    await runRepository.createAgentRun(
      run("run_02", task.id, "running", LATER),
    );
    await runRepository.createAgentRun(run("run_03", other.id, "running"));
    await runRepository.createToolCall(
      ToolCallRecordSchema.parse({
        id: "tool_01",
        taskId: task.id,
        agentRunId: "run_02",
        tool: "read_file",
        status: "running",
        input: null,
        output: null,
        error: null,
        startedAt: LATER,
        completedAt: null,
      }),
    );
    await runRepository.saveVerificationRun({
      taskId: task.id,
      revision: 0,
      evidence: passingVerification(),
    });

    expect(
      (await runRepository.findLatestAgentRun(task.id, "worker", 0))?.id,
    ).toBe("run_02");
    expect(
      await runRepository.findLatestAgentRun(task.id, "reviewer", 0),
    ).toBeNull();
    expect(
      await runRepository.findLatestAgentRun(task.id, "worker", 1),
    ).toBeNull();
    expect(await runRepository.findVerificationRun(task.id, 0)).toEqual({
      taskId: task.id,
      revision: 0,
      evidence: passingVerification(),
    });
    expect(await runRepository.findVerificationRun(task.id, 1)).toBeNull();

    const error = {
      code: "internal_error",
      message: "Interrupted",
      retryable: true,
      details: null,
    } as const;
    expect(await runRepository.interruptRunning(task.id, LATER, error)).toEqual(
      { agentRuns: 1, toolCalls: 1 },
    );
    expect(await runRepository.interruptRunning(task.id, LATER, error)).toEqual(
      { agentRuns: 0, toolCalls: 0 },
    );
    expect(
      await runRepository.findLatestAgentRun(task.id, "worker", 0),
    ).toMatchObject({ status: "failed", error, completedAt: LATER });
    expect(
      database.sqlite
        .prepare("SELECT status FROM tool_calls WHERE id = ?")
        .get("tool_01"),
    ).toEqual({ status: "failed" });
    expect(
      (await runRepository.findLatestAgentRun(other.id, "worker", 0))?.status,
    ).toBe("running");
  });
});
