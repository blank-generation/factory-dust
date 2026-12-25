import type Database from "better-sqlite3";
import { z } from "zod";

import {
  FactoryError,
  FactoryEventSchema,
  FactoryEventTypeSchema,
  FactoryEventActorSchema,
  AgentRunIdSchema,
  EventIdSchema,
  IsoTimestampSchema,
  JsonValueSchema,
  NewFactoryEventSchema,
  TaskIdSchema,
  type FactoryEvent,
  type NewFactoryEvent,
  type TaskId,
} from "../../domain/index.js";
import type { EventPage, EventRepository } from "../../ports/persistence.js";
import type { PersistenceDatabase } from "./database.js";
import { mapPersistenceError } from "./errors.js";
import {
  parseInput,
  parsePersisted,
  parsePersistedJson,
} from "./serialization.js";
import { insertEvent } from "./task-repository.js";

const EventRowSchema = z
  .object({
    id: z.string(),
    task_id: z.string(),
    sequence: z.number().int(),
    type: z.string(),
    actor: z.string(),
    agent_run_id: z.string().nullable(),
    revision: z.number().int(),
    occurred_at: z.string(),
    payload_json: z.string(),
  })
  .strict();

const EventPageInputSchema = z
  .object({
    taskId: TaskIdSchema,
    afterSequence: z.number().int().nonnegative().nullable(),
    limit: z.number().int().min(1).max(1_000),
  })
  .strict();

const LIFECYCLE_EVENT_TYPES = new Set([
  "task.created",
  "task.claimed",
  "task.cancel_requested",
  "task.cancelled",
  "task.completed",
  "task.blocked",
  "task.failed",
  "task.recovered",
  "workspace.prepared",
  "plan.created",
  "task.revision_requested",
]);

function eventFromRow(value: unknown): FactoryEvent {
  const row = parsePersisted(EventRowSchema, value, "event row");
  return parsePersisted(
    FactoryEventSchema,
    {
      id: parsePersisted(EventIdSchema, row.id, "event ID"),
      taskId: parsePersisted(TaskIdSchema, row.task_id, "event task ID"),
      sequence: row.sequence,
      type: parsePersisted(FactoryEventTypeSchema, row.type, "event type"),
      actor: parsePersisted(FactoryEventActorSchema, row.actor, "event actor"),
      agentRunId: parsePersisted(
        AgentRunIdSchema.nullable(),
        row.agent_run_id,
        "event agent run ID",
      ),
      revision: row.revision,
      occurredAt: parsePersisted(
        IsoTimestampSchema,
        row.occurred_at,
        "event timestamp",
      ),
      payload: parsePersistedJson(
        JsonValueSchema.nullable(),
        row.payload_json,
        "event payload JSON",
      ),
    },
    "event",
  );
}

export class SqliteEventRepository implements EventRepository {
  readonly #sqlite: Database.Database;

  constructor(database: PersistenceDatabase) {
    this.#sqlite = database.sqlite;
  }

  async append(eventValue: NewFactoryEvent): Promise<FactoryEvent> {
    await Promise.resolve();
    const event = parseInput(NewFactoryEventSchema, eventValue, "event");
    if (LIFECYCLE_EVENT_TYPES.has(event.type)) {
      throw new FactoryError({
        code: "invalid_input",
        message: `Lifecycle event must be written with its task operation: ${event.type}`,
        retryable: false,
        details: { eventType: event.type },
      });
    }
    try {
      return this.#sqlite.transaction(() => {
        insertEvent(this.#sqlite, event);
        const row = this.#sqlite
          .prepare("SELECT * FROM task_events WHERE id = ?")
          .get(event.id);
        return eventFromRow(row);
      })();
    } catch (error) {
      throw mapPersistenceError(error, "append event");
    }
  }

  async listForTask(
    taskIdValue: TaskId,
    afterSequenceValue: number | null,
    limitValue: number,
  ): Promise<EventPage> {
    await Promise.resolve();
    const { taskId, afterSequence, limit } = parseInput(
      EventPageInputSchema,
      {
        taskId: taskIdValue,
        afterSequence: afterSequenceValue,
        limit: limitValue,
      },
      "event page request",
    );

    try {
      const rows = this.#sqlite
        .prepare(
          `SELECT * FROM task_events
           WHERE task_id = ? AND sequence > ?
           ORDER BY sequence
           LIMIT ?`,
        )
        .all(taskId, afterSequence ?? 0, limit + 1);
      const events = rows.slice(0, limit).map(eventFromRow);
      return {
        events,
        nextSequence:
          rows.length > limit ? (events.at(-1)?.sequence ?? null) : null,
      };
    } catch (error) {
      throw mapPersistenceError(error, "list task events");
    }
  }
}
