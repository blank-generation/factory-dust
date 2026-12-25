import type Database from "better-sqlite3";
import { z } from "zod";

import {
  AgentRoleSchema,
  AgentRunIdSchema,
  AgentRunSchema,
  FactoryError,
  FactoryErrorDataSchema,
  IsoTimestampSchema,
  JsonValueSchema,
  ModelUsageSchema,
  RunStatusSchema,
  TaskIdSchema,
  ToolCallIdSchema,
  ToolCallRecordSchema,
  VerificationEvidenceSchema,
  VerificationRunRecordSchema,
  type AgentRole,
  type AgentRun,
  type FactoryErrorData,
  type IsoTimestamp,
  type TaskId,
  type ToolCallRecord,
  type VerificationRunRecord,
} from "../../domain/index.js";
import type {
  AgentRunUpdate,
  InterruptedRunCounts,
  RunRepository,
  ToolCallUpdate,
} from "../../ports/persistence.js";
import type { PersistenceDatabase } from "./database.js";
import { mapPersistenceError } from "./errors.js";
import {
  parseInput,
  parsePersisted,
  parsePersistedJson,
  serializeJson,
} from "./serialization.js";

const AgentRunRowSchema = z
  .object({
    id: z.string(),
    task_id: z.string(),
    role: z.string(),
    provider: z.string(),
    model: z.string(),
    status: z.string(),
    revision: z.number().int(),
    input_json: z.string(),
    output_json: z.string(),
    usage_json: z.string(),
    error_json: z.string(),
    started_at: z.string(),
    completed_at: z.string().nullable(),
  })
  .strict();

const ToolCallRowSchema = z
  .object({
    id: z.string(),
    task_id: z.string(),
    agent_run_id: z.string(),
    tool: z.string(),
    status: z.string(),
    input_json: z.string(),
    output_json: z.string(),
    error_json: z.string(),
    started_at: z.string(),
    completed_at: z.string().nullable(),
  })
  .strict();

const AgentRunUpdateSchema = z
  .object({
    status: RunStatusSchema,
    output: JsonValueSchema.nullable(),
    usage: ModelUsageSchema.nullable(),
    error: FactoryErrorDataSchema.nullable(),
    completedAt: IsoTimestampSchema.nullable(),
  })
  .strict();

const ToolCallUpdateSchema = z
  .object({
    status: RunStatusSchema,
    output: JsonValueSchema.nullable(),
    error: FactoryErrorDataSchema.nullable(),
    completedAt: IsoTimestampSchema.nullable(),
  })
  .strict();

const AgentTaskRowSchema = z.object({ task_id: z.string() }).strict();

const VerificationRunRowSchema = z
  .object({
    id: z.string(),
    task_id: z.string(),
    revision: z.number().int(),
    evidence_json: z.string(),
  })
  .strict();

const RevisionLookupSchema = z
  .object({
    taskId: TaskIdSchema,
    revision: z.number().int().nonnegative(),
  })
  .strict();

const InterruptionSchema = z
  .object({
    taskId: TaskIdSchema,
    completedAt: IsoTimestampSchema,
    error: FactoryErrorDataSchema,
  })
  .strict();

function agentRunFromRow(value: unknown): AgentRun {
  const row = parsePersisted(AgentRunRowSchema, value, "agent run row");
  return parsePersisted(
    AgentRunSchema,
    {
      id: row.id,
      taskId: row.task_id,
      role: row.role,
      provider: row.provider,
      model: row.model,
      status: row.status,
      revision: row.revision,
      input: parsePersistedJson(
        JsonValueSchema,
        row.input_json,
        "agent run input JSON",
      ),
      output: parsePersistedJson(
        JsonValueSchema.nullable(),
        row.output_json,
        "agent run output JSON",
      ),
      usage: parsePersistedJson(
        ModelUsageSchema.nullable(),
        row.usage_json,
        "agent run usage JSON",
      ),
      error: parsePersistedJson(
        FactoryErrorDataSchema.nullable(),
        row.error_json,
        "agent run error JSON",
      ),
      startedAt: row.started_at,
      completedAt: row.completed_at,
    },
    "agent run",
  );
}

function toolCallFromRow(value: unknown): ToolCallRecord {
  const row = parsePersisted(ToolCallRowSchema, value, "tool call row");
  return parsePersisted(
    ToolCallRecordSchema,
    {
      id: row.id,
      taskId: row.task_id,
      agentRunId: row.agent_run_id,
      tool: row.tool,
      status: row.status,
      input: parsePersistedJson(
        JsonValueSchema,
        row.input_json,
        "tool call input JSON",
      ),
      output: parsePersistedJson(
        JsonValueSchema.nullable(),
        row.output_json,
        "tool call output JSON",
      ),
      error: parsePersistedJson(
        FactoryErrorDataSchema.nullable(),
        row.error_json,
        "tool call error JSON",
      ),
      startedAt: row.started_at,
      completedAt: row.completed_at,
    },
    "tool call",
  );
}

function verificationRunFromRow(value: unknown): VerificationRunRecord {
  const row = parsePersisted(
    VerificationRunRowSchema,
    value,
    "verification run row",
  );
  return parsePersisted(
    VerificationRunRecordSchema,
    {
      taskId: row.task_id,
      revision: row.revision,
      evidence: parsePersistedJson(
        VerificationEvidenceSchema,
        row.evidence_json,
        "verification evidence JSON",
      ),
    },
    "verification run",
  );
}

export class SqliteRunRepository implements RunRepository {
  readonly #sqlite: Database.Database;

  constructor(database: PersistenceDatabase) {
    this.#sqlite = database.sqlite;
  }

  async createAgentRun(runValue: AgentRun): Promise<void> {
    await Promise.resolve();
    const run = parseInput(AgentRunSchema, runValue, "agent run");
    try {
      this.#sqlite
        .prepare(
          `INSERT INTO agent_runs (
            id, task_id, role, provider, model, status, revision, input_json,
            output_json, usage_json, error_json, started_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          run.id,
          run.taskId,
          run.role,
          run.provider,
          run.model,
          run.status,
          run.revision,
          serializeJson(run.input),
          serializeJson(run.output),
          serializeJson(run.usage),
          serializeJson(run.error),
          run.startedAt,
          run.completedAt,
        );
    } catch (error) {
      throw mapPersistenceError(error, "create agent run");
    }
  }

  async updateAgentRun(
    idValue: AgentRun["id"],
    updateValue: AgentRunUpdate,
  ): Promise<void> {
    await Promise.resolve();
    const id = parseInput(AgentRunIdSchema, idValue, "agent run ID");
    const update = parseInput(
      AgentRunUpdateSchema,
      updateValue,
      "agent run update",
    );
    try {
      const row = this.#sqlite
        .prepare("SELECT * FROM agent_runs WHERE id = ?")
        .get(id);
      if (row === undefined) {
        throw new FactoryError({
          code: "not_found",
          message: `Agent run not found: ${id}`,
          retryable: false,
          details: { agentRunId: id },
        });
      }
      const current = agentRunFromRow(row);
      const next = parseInput(
        AgentRunSchema,
        { ...current, ...update },
        "updated agent run",
      );
      this.#sqlite
        .prepare(
          `UPDATE agent_runs SET
            status = ?, output_json = ?, usage_json = ?, error_json = ?,
            completed_at = ?
          WHERE id = ?`,
        )
        .run(
          next.status,
          serializeJson(next.output),
          serializeJson(next.usage),
          serializeJson(next.error),
          next.completedAt,
          id,
        );
    } catch (error) {
      throw mapPersistenceError(error, "update agent run");
    }
  }

  async createToolCall(callValue: ToolCallRecord): Promise<void> {
    await Promise.resolve();
    const call = parseInput(ToolCallRecordSchema, callValue, "tool call");
    try {
      const relationRow = this.#sqlite
        .prepare("SELECT task_id FROM agent_runs WHERE id = ?")
        .get(call.agentRunId);
      if (relationRow === undefined) {
        throw new FactoryError({
          code: "not_found",
          message: `Agent run not found: ${call.agentRunId}`,
          retryable: false,
          details: { agentRunId: call.agentRunId },
        });
      }
      const relation = parsePersisted(
        AgentTaskRowSchema,
        relationRow,
        "agent run relation",
      );
      const agentTaskId = parsePersisted(
        TaskIdSchema,
        relation.task_id,
        "agent run task ID",
      );
      if (agentTaskId !== call.taskId) {
        throw new FactoryError({
          code: "conflict",
          message: "Tool call and agent run belong to different tasks",
          retryable: false,
          details: null,
        });
      }

      this.#sqlite
        .prepare(
          `INSERT INTO tool_calls (
            id, task_id, agent_run_id, tool, status, input_json, output_json,
            error_json, started_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          call.id,
          call.taskId,
          call.agentRunId,
          call.tool,
          call.status,
          serializeJson(call.input),
          serializeJson(call.output),
          serializeJson(call.error),
          call.startedAt,
          call.completedAt,
        );
    } catch (error) {
      throw mapPersistenceError(error, "create tool call");
    }
  }

  async updateToolCall(
    idValue: ToolCallRecord["id"],
    updateValue: ToolCallUpdate,
  ): Promise<void> {
    await Promise.resolve();
    const id = parseInput(ToolCallIdSchema, idValue, "tool call ID");
    const update = parseInput(
      ToolCallUpdateSchema,
      updateValue,
      "tool call update",
    );
    try {
      const row = this.#sqlite
        .prepare("SELECT * FROM tool_calls WHERE id = ?")
        .get(id);
      if (row === undefined) {
        throw new FactoryError({
          code: "not_found",
          message: `Tool call not found: ${id}`,
          retryable: false,
          details: { toolCallId: id },
        });
      }
      const current = toolCallFromRow(row);
      const next = parseInput(
        ToolCallRecordSchema,
        { ...current, ...update },
        "updated tool call",
      );
      this.#sqlite
        .prepare(
          `UPDATE tool_calls SET
            status = ?, output_json = ?, error_json = ?, completed_at = ?
          WHERE id = ?`,
        )
        .run(
          next.status,
          serializeJson(next.output),
          serializeJson(next.error),
          next.completedAt,
          id,
        );
    } catch (error) {
      throw mapPersistenceError(error, "update tool call");
    }
  }

  async saveVerificationRun(runValue: VerificationRunRecord): Promise<void> {
    await Promise.resolve();
    const run = parseInput(
      VerificationRunRecordSchema,
      runValue,
      "verification run",
    );
    try {
      this.#sqlite
        .prepare(
          `INSERT INTO verification_runs (id, task_id, revision, evidence_json)
           VALUES (?, ?, ?, ?)`,
        )
        .run(
          run.evidence.id,
          run.taskId,
          run.revision,
          serializeJson(run.evidence),
        );
    } catch (error) {
      throw mapPersistenceError(error, "save verification run");
    }
  }

  async findLatestAgentRun(
    taskIdValue: TaskId,
    roleValue: AgentRole,
    revisionValue: number,
  ): Promise<AgentRun | null> {
    await Promise.resolve();
    const { taskId, revision } = parseInput(
      RevisionLookupSchema,
      { taskId: taskIdValue, revision: revisionValue },
      "agent run lookup",
    );
    const role = parseInput(AgentRoleSchema, roleValue, "agent role");
    try {
      const row = this.#sqlite
        .prepare(
          `SELECT * FROM agent_runs
           WHERE task_id = ? AND role = ? AND revision = ?
           ORDER BY started_at DESC, rowid DESC
           LIMIT 1`,
        )
        .get(taskId, role, revision);
      return row === undefined ? null : agentRunFromRow(row);
    } catch (error) {
      throw mapPersistenceError(error, "find agent run");
    }
  }

  async findVerificationRun(
    taskIdValue: TaskId,
    revisionValue: number,
  ): Promise<VerificationRunRecord | null> {
    await Promise.resolve();
    const { taskId, revision } = parseInput(
      RevisionLookupSchema,
      { taskId: taskIdValue, revision: revisionValue },
      "verification run lookup",
    );
    try {
      const row = this.#sqlite
        .prepare(
          "SELECT * FROM verification_runs WHERE task_id = ? AND revision = ?",
        )
        .get(taskId, revision);
      return row === undefined ? null : verificationRunFromRow(row);
    } catch (error) {
      throw mapPersistenceError(error, "find verification run");
    }
  }

  async interruptRunning(
    taskIdValue: TaskId,
    completedAtValue: IsoTimestamp,
    errorValue: FactoryErrorData,
  ): Promise<InterruptedRunCounts> {
    await Promise.resolve();
    const { taskId, completedAt, error } = parseInput(
      InterruptionSchema,
      { taskId: taskIdValue, completedAt: completedAtValue, error: errorValue },
      "run interruption",
    );
    const errorJson = serializeJson(error);
    try {
      return this.#sqlite.transaction(() => {
        const toolCalls = this.#sqlite
          .prepare(
            `UPDATE tool_calls SET status = 'failed', error_json = ?,
               completed_at = ?
             WHERE task_id = ? AND status = 'running'`,
          )
          .run(errorJson, completedAt, taskId).changes;
        const agentRuns = this.#sqlite
          .prepare(
            `UPDATE agent_runs SET status = 'failed', error_json = ?,
               completed_at = ?
             WHERE task_id = ? AND status = 'running'`,
          )
          .run(errorJson, completedAt, taskId).changes;
        return { agentRuns, toolCalls };
      })();
    } catch (cause) {
      throw mapPersistenceError(cause, "interrupt running runs");
    }
  }
}
