# Factory Dust Operator Runbook

## Safety posture

Factory Dust v0.1 is a **trusted-repository local prototype, not a sandbox**. It executes operator-configured verification commands against code that a model may have edited, running with the host user's privileges. Git worktrees isolate edits from the source checkout; they do **not** isolate processes, credentials, the network, or the host filesystem. Only run it against repositories you trust, and never describe worktrees or command allowlists as sandboxing. Untrusted repositories require a future container or VM boundary.

Additional safeguards in force:

- the API binds only to `127.0.0.1` and the local model endpoint must resolve to a loopback hostname;
- the API rejects requests with a non-loopback `Host` or a foreign `Origin` (D-030);
- only repositories listed in the operator policy are accepted;
- `.git`, configured denied paths, absolute paths, traversal, and symlinks are rejected in model-accessible paths;
- denied paths match regardless of letter case; spell non-ASCII names exactly as stored on disk (D-030);
- subprocess environments are reduced to the operator allowlist;
- only operator-owned command argv definitions run;
- file, output, diff, model-turn, tool-call, time, and revision budgets are enforced;
- repository-owned files never grant permissions.

## Prerequisites

- Node.js 24 and pnpm 11 (see `package.json`).
- Git available on `PATH` for worktree operations.
- A loopback OpenAI-compatible model server, for example LM Studio at `http://127.0.0.1:1234/v1`.
- A frontier OpenAI-compatible planner/reviewer provider and API key.

## Configure

Environment variables:

| Variable                     | Purpose                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `FACTORY_PORT`               | API port; default `4040`. Host is fixed to `127.0.0.1`.                            |
| `DATABASE_PATH`              | SQLite path; default `./data/factory.db`.                                          |
| `FACTORY_POLICY_FILE`        | Operator policy JSON; default `./factory.policy.json`.                             |
| `LOCAL_MODEL_BASE_URL`       | Loopback worker endpoint; default `http://127.0.0.1:1234/v1`.                      |
| `LOCAL_MODEL_API_KEY`        | Local key; default `local`.                                                        |
| `LOCAL_WORKER_MODEL`         | Worker model id.                                                                   |
| `FRONTIER_PROVIDER`          | Planner/reviewer preset: `openai` (default), `deepseek`, `anthropic`, or `custom`. |
| `FRONTIER_BASE_URL`          | Overrides the preset endpoint; required for `custom`.                              |
| `FRONTIER_API_KEY`           | Planner/reviewer key. Falls back to `OPENAI_API_KEY`.                              |
| `FRONTIER_STRUCTURED_OUTPUT` | `json_schema` or `json_object`; overrides the preset.                              |
| `FRONTIER_REASONING_EFFORT`  | `true` or `false`; overrides the preset.                                           |
| `FRONTIER_MAX_TOKENS_FIELD`  | `max_completion_tokens` or `max_tokens`; overrides the preset.                     |
| `OPENAI_BASE_URL`            | Legacy fallback for the frontier endpoint.                                         |
| `OPENAI_API_KEY`             | Legacy fallback for the frontier key.                                              |
| `PLANNER_MODEL`              | Planner model id.                                                                  |
| `REVIEWER_MODEL`             | Reviewer model id.                                                                 |

Frontier presets: `openai` (strict `json_schema`, `reasoning_effort`, `max_completion_tokens`), `deepseek` and `anthropic` (JSON-object mode, `max_tokens`, no `reasoning_effort`), and `custom` (JSON-object defaults; supply `FRONTIER_BASE_URL`). The worker stays on the local loopback provider. See D-019.

Provide an operator policy JSON. `factory.policy.example.json` is a starting point; every repository entry pins the absolute root and its full task policy (allowed tools, readable/writable/denied paths, writable extensions, and fixed verification command argv). Relative process paths resolve from the Factory Dust working directory, never the target repository. Duplicate roots and command names are rejected.

## Run

`pnpm start` loads `./.env` automatically (override the path with `FACTORY_ENV_FILE`); existing environment variables are never overwritten by the file.

```sh
pnpm install
pnpm build
pnpm start            # loads config, reconciles interrupted tasks, starts runner + API
pnpm cli submit --repository /absolute/repo --objective "Add a tested greeting"
pnpm cli status <task-id>
pnpm cli events <task-id> --after-sequence 0
pnpm cli cancel <task-id>
```

See [HTTP API](http-api.md) and [CLI](cli.md) for contracts. Startup fails safely if configuration, policy, or the database cannot be loaded.

### Local web UI

Open `http://127.0.0.1:4040/` after `pnpm start` for the built-in test console: it lists tasks, submits a task against an allowlisted repository, streams a task's event timeline (polling), and cancels. It is a pure API client with no authentication — any local process can submit tasks — so keep it loopback-only. Scenario presets are saved in the browser, not on the server.

## Lifecycle and evidence

A task moves `queued → preparing → planning → executing → verifying → reviewing → completed`, with `revising` repairs after failed verification or a rejected review. Completion requires independent verification of every configured command for the captured snapshot, an unchanged workspace snapshot at review, and reviewer approval. Persisted evidence includes the base SHA, workspace, plan, ordered events, agent runs, tool calls, verification runs, review, and final result with the reviewed diff hash.

## Recovery and cancellation

- On startup, tasks left in active states are reconciled before the API serves requests (D-029). Agent runs and tool calls still marked `running` are marked `failed` as interrupted. Each task is then:
  - `cancelled`, if cancellation was requested;
  - resumed, with a `task.resumed` event: the interrupted stage restarts from its beginning using persisted state, before queued tasks run. An interrupted model turn is repeated, not continued, and edits it left in the worktree are kept and still verified and reviewed. Saved verification evidence is reused only if the worktree snapshot is unchanged;
  - `blocked` with a `task.recovered` event whose `reason` says why it could not resume: `resume_disabled`, `resume_attempts_exhausted`, `deadline_exhausted`, `missing_resume_state`, `resume_state_unreadable`, `workspace_unavailable`, or `workspace_changed`.
- Resume attempts per task are limited by `recovery.maxResumeAttempts` in the policy file (0-5, default 1). Set it to `0` to block every interrupted task instead of resuming. Downtime does not count against `taskTimeoutMs`; a resumed run gets the task's remaining active time.
- Queued tasks stay queued.
- `POST /tasks/:id/cancel` (or `pnpm cli cancel`) persists cancellation intent and aborts active work; the runner transitions the task to `cancelled`. The 202 response acknowledges intent, not immediate termination.
- Worktrees are retained after a task ends so results are inspectable under the configured `worktreeRoot`.
- Graceful shutdown stops dequeuing, aborts active work, waits for it, then closes the database.

## Known limitations

- Crash resume restarts whole stages: an interrupted model turn is paid for again. Subprocesses orphaned by a killed service are not tracked; stop stray verification processes before restarting. A crash after the worktree is created but before planning starts fails on resume with a workspace conflict.
- Not a sandbox; see the safety posture above.
- `search_files` requires an `rg` executable on the host or an injected path.
- Workspace snapshots stream regular untracked-file content into bounded hashing; oversized files, aggregate content, and Git output fail closed under the persisted task budgets.
- Real frontier-provider planning/review (OpenAI) requires operator credentials; LM Studio alone is not sufficient.
- Gate 5 passed on September 28, 2026 with five real-provider milestone runs; repeat the procedure below when changing providers, models, or acceptance policy.

## Gate 5 acceptance procedure

With real providers configured, run the milestone task at least five times against a small trusted repository and record for each: terminal status, duration, revision count, model calls, and failures. Target at least four successes out of five. Use `pnpm cli status` and `pnpm cli events` for each task, and retain the task database and worktrees as evidence.

## Troubleshooting

- **Startup fails immediately:** check `FRONTIER_API_KEY` (or `OPENAI_API_KEY`), `PLANNER_MODEL`, `REVIEWER_MODEL`, the policy file path/JSON, and the database path.
- **Frontier returns schema-invalid JSON:** in `json_object` mode (DeepSeek/Anthropic/custom) strict schema enforcement is unavailable, so the task fails as `malformed_model_output`. Use a stronger model or switch capabilities if the endpoint supports `json_schema`.
- **Worker answers in prose instead of calling tools:** confirm the loaded model's function/tool-use template is enabled in LM Studio, and pick a model with reliable tool calling. The worker prompt already lists the exact allowed tool and command names.
- **Worker loops on tool errors:** the circuit breaker aborts after 5 consecutive recoverable tool failures (D-025); a run that fails this way indicates a model that does not adapt to tool feedback.
- **Task fails with `provider_error` or `timeout`:** confirm the worker endpoint is reachable and the model id matches the server.
- **Task fails with `policy_denied`:** the model requested a path/tool outside the snapshotted task policy.
- **Task `blocked` with `budget_exhausted`:** verification or review exhausted revisions, or a size/time budget was hit. Inspect events for the failing command.
- **`task.recovered` on startup:** the previous process stopped mid-task and the task could not resume; the event's `reason` and the task's `failure` say why. Submit a new task.
- **`task.resumed` on startup:** the previous process stopped mid-task and the task continues from the start of its interrupted stage.
