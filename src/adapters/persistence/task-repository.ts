import type Database from "better-sqlite3";
import { z } from "zod";

import {
  assertTaskTransition,
  FactoryError,
  FactoryErrorDataSchema,
  IsoTimestampSchema,
  NewFactoryEventSchema,
  TaskBudgetsSchema,
  TaskIdSchema,
  TaskPlanSchema,
  TaskPolicySnapshotSchema,
  TaskResultSchema,
  TaskSchema,
  TaskStatusSchema,
  WorkspaceSchema,
  isTerminalTaskStatus,
  type NewFactoryEvent,
  type Task,
  type TaskId,
  type TaskStatus,
} from "../../domain/index.js";
import type {
  TaskCancellationRequest,
  TaskRepository,
  TaskTransition,
} from "../../ports/persistence.js";
import type { PersistenceDatabase } from "./database.js";
import { mapPersistenceError } from "./errors.js";
import {
  parseInput,
  parsePersisted,
  parsePersistedJson,
  serializeJson,
} from "./serialization.js";

const TaskRowSchema = z
  .object({
    id: z.string(),
    objective: z.string(),
    repository_root: z.string(),
    base_ref: z.string(),
    policy_json: z.string(),
    status: z.string(),
    plan_json: z.string(),
    workspace_json: z.string(),
    revision_count: z.number().int(),
    budgets_json: z.string(),
    result_json: z.string(),
    failure_json: z.string(),
    cancellation_requested_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

const TaskMutationSchema = z
  .object({
    plan: TaskPlanSchema.nullable().optional(),
    workspace: WorkspaceSchema.nullable().optional(),
    revisionCount: z.number().int().nonnegative().optional(),
    result: TaskResultSchema.nullable().optional(),
    failure: FactoryErrorDataSchema.nullable().optional(),
    cancellationRequestedAt: IsoTimestampSchema.nullable().optional(),
  })
  .strict();

const TaskTransitionSchema = z
  .object({
    taskId: TaskIdSchema,
    expectedStatus: TaskStatusSchema,
    nextStatus: TaskStatusSchema,
    updatedAt: IsoTimestampSchema,
    mutation: TaskMutationSchema,
    event: NewFactoryEventSchema,
  })
  .strict();

const TaskCancellationRequestSchema = z
  .object({
    taskId: TaskIdSchema,
    requestedAt: IsoTimestampSchema,
    event: NewFactoryEventSchema,
  })
  .strict();

const INSERT_TASK_SQL = `
  INSERT INTO tasks (
    id, objective, repository_root, base_ref, policy_json, status,
    plan_json, workspace_json, revision_count, budgets_json, result_json,
    failure_json, cancellation_requested_at, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const INSERT_EVENT_SQL = `
  INSERT INTO task_events (
    id, task_id, sequence, type, actor, agent_run_id, revision,
    occurred_at, payload_json
  ) VALUES (
    ?, ?,
    (SELECT COALESCE(MAX(sequence), 0) + 1 FROM task_events WHERE task_id = ?),
    ?, ?, ?, ?, ?, ?
  )
`;

function taskFromRow(value: unknown): Task {
  const row = parsePersisted(TaskRowSchema, value, "task row");
  return parsePersisted(
    TaskSchema,
    {
      id: row.id,
      objective: row.objective,
      repositoryRoot: row.repository_root,
      baseRef: row.base_ref,
      policy: parsePersistedJson(
        TaskPolicySnapshotSchema,
        row.policy_json,
        "task policy JSON",
      ),
      status: row.status,
      plan: parsePersistedJson(
        TaskPlanSchema.nullable(),
        row.plan_json,
        "task plan JSON",
      ),
      workspace: parsePersistedJson(
        WorkspaceSchema.nullable(),
        row.workspace_json,
        "task workspace JSON",
      ),
      revisionCount: row.revision_count,
      budgets: parsePersistedJson(
        TaskBudgetsSchema,
        row.budgets_json,
        "task budgets JSON",
      ),
      result: parsePersistedJson(
        TaskResultSchema.nullable(),
        row.result_json,
        "task result JSON",
      ),
      failure: parsePersistedJson(
        FactoryErrorDataSchema.nullable(),
        row.failure_json,
        "task failure JSON",
      ),
      cancellationRequestedAt: row.cancellation_requested_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    "task",
  );
}

function insertTask(sqlite: Database.Database, task: Task): void {
  sqlite
    .prepare(INSERT_TASK_SQL)
    .run(
      task.id,
      task.objective,
      task.repositoryRoot,
      task.baseRef,
      serializeJson(task.policy),
      task.status,
      serializeJson(task.plan),
      serializeJson(task.workspace),
      task.revisionCount,
      serializeJson(task.budgets),
      serializeJson(task.result),
      serializeJson(task.failure),
      task.cancellationRequestedAt,
      task.createdAt,
      task.updatedAt,
    );
}

export function insertEvent(
  sqlite: Database.Database,
  event: NewFactoryEvent,
): void {
  sqlite
    .prepare(INSERT_EVENT_SQL)
    .run(
      event.id,
      event.taskId,
      event.taskId,
      event.type,
      event.actor,
      event.agentRunId,
      event.revision,
      event.occurredAt,
      serializeJson(event.payload),
    );
}

function applyMutation(
  task: Task,
  mutation: z.infer<typeof TaskMutationSchema>,
): Task {
  return {
    ...task,
    ...(mutation.plan === undefined ? {} : { plan: mutation.plan }),
    ...(mutation.workspace === undefined
      ? {}
      : { workspace: mutation.workspace }),
    ...(mutation.revisionCount === undefined
      ? {}
      : { revisionCount: mutation.revisionCount }),
    ...(mutation.result === undefined ? {} : { result: mutation.result }),
    ...(mutation.failure === undefined ? {} : { failure: mutation.failure }),
    ...(mutation.cancellationRequestedAt === undefined
      ? {}
      : { cancellationRequestedAt: mutation.cancellationRequestedAt }),
  };
}

export class SqliteTaskRepository implements TaskRepository {
  readonly #sqlite: Database.Database;

  constructor(database: PersistenceDatabase) {
    this.#sqlite = database.sqlite;
  }

  async create(taskValue: Task, eventValue: NewFactoryEvent): Promise<void> {
    await Promise.resolve();
    const task = parseInput(TaskSchema, taskValue, "task");
    const event = parseInput(NewFactoryEventSchema, eventValue, "task event");
    if (event.taskId !== task.id) {
      throw new FactoryError({
        code: "invalid_input",
        message: "Creation event task ID does not match task ID",
        retryable: false,
        details: null,
      });
    }

    try {
      this.#sqlite.transaction(() => {
        insertTask(this.#sqlite, task);
        insertEvent(this.#sqlite, event);
      })();
    } catch (error) {
      throw mapPersistenceError(error, "create task");
    }
  }

  async findById(idValue: TaskId): Promise<Task | null> {
    await Promise.resolve();
    const id = parseInput(TaskIdSchema, idValue, "task ID");
    try {
      const row = this.#sqlite
        .prepare("SELECT * FROM tasks WHERE id = ?")
        .get(id);
      return row === undefined ? null : taskFromRow(row);
    } catch (error) {
      throw mapPersistenceError(error, "read task");
    }
  }

  async findNextQueued(): Promise<Task | null> {
    await Promise.resolve();
    try {
      const row = this.#sqlite
        .prepare(
          "SELECT * FROM tasks WHERE status = 'queued' ORDER BY created_at, id LIMIT 1",
        )
        .get();
      return row === undefined ? null : taskFromRow(row);
    } catch (error) {
      throw mapPersistenceError(error, "find next queued task");
    }
  }

  async findByStatuses(statusValues: readonly TaskStatus[]): Promise<Task[]> {
    await Promise.resolve();
    const statuses = statusValues.map((status) =>
      parseInput(TaskStatusSchema, status, "task status"),
    );
    if (statuses.length === 0) return [];

    try {
      const placeholders = statuses.map(() => "?").join(", ");
      const rows = this.#sqlite
        .prepare(
          `SELECT * FROM tasks WHERE status IN (${placeholders}) ORDER BY created_at, id`,
        )
        .all(...statuses);
      return rows.map(taskFromRow);
    } catch (error) {
      throw mapPersistenceError(error, "find tasks by status");
    }
  }

  async listRecent(limitValue: number): Promise<Task[]> {
    await Promise.resolve();
    const limit = parseInput(
      z.number().int().min(1).max(1_000),
      limitValue,
      "task list limit",
    );
    try {
      const rows = this.#sqlite
        .prepare(
          "SELECT * FROM tasks ORDER BY created_at DESC, id DESC LIMIT ?",
        )
        .all(limit);
      return rows.map(taskFromRow);
    } catch (error) {
      throw mapPersistenceError(error, "list recent tasks");
    }
  }

  async requestCancellation(
    inputValue: TaskCancellationRequest,
  ): Promise<Task> {
    await Promise.resolve();
    const input = parseInput(
      TaskCancellationRequestSchema,
      inputValue,
      "task cancellation request",
    );
    if (
      input.event.taskId !== input.taskId ||
      input.event.type !== "task.cancel_requested" ||
      input.event.occurredAt !== input.requestedAt
    ) {
      throw new FactoryError({
        code: "invalid_input",
        message: "Cancellation event does not match its task and timestamp",
        retryable: false,
        details: null,
      });
    }

    try {
      return this.#sqlite.transaction(() => {
        const row = this.#sqlite
          .prepare("SELECT * FROM tasks WHERE id = ?")
          .get(input.taskId);
        if (row === undefined) {
          throw new FactoryError({
            code: "not_found",
            message: `Task not found: ${input.taskId}`,
            retryable: false,
            details: { taskId: input.taskId },
          });
        }

        const current = taskFromRow(row);
        if (isTerminalTaskStatus(current.status)) {
          throw new FactoryError({
            code: "conflict",
            message: `Cannot cancel terminal task: ${input.taskId}`,
            retryable: false,
            details: { taskId: input.taskId, status: current.status },
          });
        }
        if (current.cancellationRequestedAt !== null) return current;

        const next = parseInput(
          TaskSchema,
          {
            ...current,
            cancellationRequestedAt: input.requestedAt,
            updatedAt: input.requestedAt,
          },
          "task with cancellation requested",
        );
        const result = this.#sqlite
          .prepare(
            `UPDATE tasks
             SET cancellation_requested_at = ?, updated_at = ?
             WHERE id = ? AND cancellation_requested_at IS NULL`,
          )
          .run(input.requestedAt, input.requestedAt, input.taskId);
        if (result.changes !== 1) {
          throw new FactoryError({
            code: "conflict",
            message: `Task changed while requesting cancellation: ${input.taskId}`,
            retryable: false,
            details: { taskId: input.taskId },
          });
        }

        insertEvent(this.#sqlite, input.event);
        return next;
      })();
    } catch (error) {
      throw mapPersistenceError(error, "request task cancellation");
    }
  }

  async transition(inputValue: TaskTransition): Promise<Task> {
    await Promise.resolve();
    const input = parseInput(
      TaskTransitionSchema,
      inputValue,
      "task transition",
    );
    if (input.event.taskId !== input.taskId) {
      throw new FactoryError({
        code: "invalid_input",
        message: "Transition event task ID does not match task ID",
        retryable: false,
        details: null,
      });
    }

    try {
      return this.#sqlite.transaction(() => {
        const row = this.#sqlite
          .prepare("SELECT * FROM tasks WHERE id = ?")
          .get(input.taskId);
        if (row === undefined) {
          throw new FactoryError({
            code: "not_found",
            message: `Task not found: ${input.taskId}`,
            retryable: false,
            details: { taskId: input.taskId },
          });
        }

        const current = taskFromRow(row);
        if (current.status !== input.expectedStatus) {
          throw new FactoryError({
            code: "conflict",
            message: `Expected task ${input.taskId} to have status ${input.expectedStatus}, but found ${current.status}`,
            retryable: false,
            details: {
              taskId: input.taskId,
              expectedStatus: input.expectedStatus,
              actualStatus: current.status,
            },
          });
        }

        assertTaskTransition(current.status, input.nextStatus);
        const next = parseInput(
          TaskSchema,
          {
            ...applyMutation(current, input.mutation),
            status: input.nextStatus,
            updatedAt: input.updatedAt,
          },
          "transitioned task",
        );

        const result = this.#sqlite
          .prepare(
            `UPDATE tasks SET
              status = ?, plan_json = ?, workspace_json = ?, revision_count = ?,
              result_json = ?, failure_json = ?, cancellation_requested_at = ?,
              updated_at = ?
            WHERE id = ? AND status = ?`,
          )
          .run(
            next.status,
            serializeJson(next.plan),
            serializeJson(next.workspace),
            next.revisionCount,
            serializeJson(next.result),
            serializeJson(next.failure),
            next.cancellationRequestedAt,
            next.updatedAt,
            next.id,
            input.expectedStatus,
          );

        if (result.changes !== 1) {
          throw new FactoryError({
            code: "conflict",
            message: `Task changed while transitioning: ${input.taskId}`,
            retryable: false,
            details: { taskId: input.taskId },
          });
        }

        insertEvent(this.#sqlite, input.event);
        return next;
      })();
    } catch (error) {
      throw mapPersistenceError(error, "transition task");
    }
  }
}
