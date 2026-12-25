CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  objective TEXT NOT NULL,
  repository_root TEXT NOT NULL,
  base_ref TEXT NOT NULL,
  policy_json TEXT NOT NULL,
  status TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  workspace_json TEXT NOT NULL,
  revision_count INTEGER NOT NULL CHECK (revision_count >= 0),
  budgets_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  failure_json TEXT NOT NULL,
  cancellation_requested_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX tasks_status_created_at_idx
  ON tasks (status, created_at, id);

CREATE TABLE task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  type TEXT NOT NULL,
  actor TEXT NOT NULL,
  agent_run_id TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  occurred_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  UNIQUE (task_id, sequence)
);

CREATE INDEX task_events_task_sequence_idx
  ON task_events (task_id, sequence);

CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  input_json TEXT NOT NULL,
  output_json TEXT NOT NULL,
  usage_json TEXT NOT NULL,
  error_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX agent_runs_task_started_at_idx
  ON agent_runs (task_id, started_at, id);

CREATE TABLE tool_calls (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  status TEXT NOT NULL,
  input_json TEXT NOT NULL,
  output_json TEXT NOT NULL,
  error_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX tool_calls_agent_run_started_at_idx
  ON tool_calls (agent_run_id, started_at, id);

CREATE TABLE verification_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  evidence_json TEXT NOT NULL,
  UNIQUE (task_id, revision)
);

CREATE INDEX verification_runs_task_revision_idx
  ON verification_runs (task_id, revision);
