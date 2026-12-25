import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    objective: text("objective").notNull(),
    repositoryRoot: text("repository_root").notNull(),
    baseRef: text("base_ref").notNull(),
    policyJson: text("policy_json").notNull(),
    status: text("status").notNull(),
    planJson: text("plan_json").notNull(),
    workspaceJson: text("workspace_json").notNull(),
    revisionCount: integer("revision_count").notNull(),
    budgetsJson: text("budgets_json").notNull(),
    resultJson: text("result_json").notNull(),
    failureJson: text("failure_json").notNull(),
    cancellationRequestedAt: text("cancellation_requested_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("tasks_status_created_at_idx").on(
      table.status,
      table.createdAt,
      table.id,
    ),
  ],
);

export const taskEvents = sqliteTable(
  "task_events",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    type: text("type").notNull(),
    actor: text("actor").notNull(),
    agentRunId: text("agent_run_id"),
    revision: integer("revision").notNull(),
    occurredAt: text("occurred_at").notNull(),
    payloadJson: text("payload_json").notNull(),
  },
  (table) => [
    uniqueIndex("task_events_task_sequence_unique").on(
      table.taskId,
      table.sequence,
    ),
    index("task_events_task_sequence_idx").on(table.taskId, table.sequence),
  ],
);

export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    status: text("status").notNull(),
    revision: integer("revision").notNull(),
    inputJson: text("input_json").notNull(),
    outputJson: text("output_json").notNull(),
    usageJson: text("usage_json").notNull(),
    errorJson: text("error_json").notNull(),
    startedAt: text("started_at").notNull(),
    completedAt: text("completed_at"),
  },
  (table) => [
    index("agent_runs_task_started_at_idx").on(
      table.taskId,
      table.startedAt,
      table.id,
    ),
  ],
);

export const toolCalls = sqliteTable(
  "tool_calls",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    agentRunId: text("agent_run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    status: text("status").notNull(),
    inputJson: text("input_json").notNull(),
    outputJson: text("output_json").notNull(),
    errorJson: text("error_json").notNull(),
    startedAt: text("started_at").notNull(),
    completedAt: text("completed_at"),
  },
  (table) => [
    index("tool_calls_agent_run_started_at_idx").on(
      table.agentRunId,
      table.startedAt,
      table.id,
    ),
  ],
);

export const verificationRuns = sqliteTable(
  "verification_runs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    evidenceJson: text("evidence_json").notNull(),
  },
  (table) => [
    uniqueIndex("verification_runs_task_revision_unique").on(
      table.taskId,
      table.revision,
    ),
    index("verification_runs_task_revision_idx").on(
      table.taskId,
      table.revision,
    ),
  ],
);

export const persistenceSchema = {
  tasks,
  taskEvents,
  agentRuns,
  toolCalls,
  verificationRuns,
};
