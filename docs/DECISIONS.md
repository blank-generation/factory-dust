# Factory Dust Decision Log

Record decisions that affect contracts, architecture, security, dependencies, or agent ownership. Do not use this file for routine implementation details.

## Status Values

- `proposed`: needs approval before dependent work starts
- `accepted`: authoritative for v0.1
- `superseded`: replaced by a later decision

## Index

| ID    | Decision                                | Status     | Date       |
| ----- | --------------------------------------- | ---------- | ---------- |
| D-001 | Factory Dust-only v0.1 scope            | accepted   | 2026-09-26 |
| D-002 | Trusted-repository security posture     | accepted   | 2026-09-26 |
| D-003 | Contract-first dependency direction     | accepted   | 2026-09-26 |
| D-004 | Worktrees precede model access          | accepted   | 2026-09-26 |
| D-005 | Revision and completion semantics       | accepted   | 2026-09-26 |
| D-006 | Single in-process runner                | accepted   | 2026-09-26 |
| D-007 | SQLite driver                           | accepted   | 2026-09-26 |
| D-008 | Common model API protocol               | accepted   | 2026-09-26 |
| D-009 | Repository-owned configuration          | accepted   | 2026-09-26 |
| D-010 | Interrupted task recovery               | superseded | 2026-09-26 |
| D-011 | Domain serialization and plan authority | accepted   | 2026-09-26 |
| D-012 | Transactional lifecycle persistence     | accepted   | 2026-09-26 |
| D-013 | Operator configuration sources          | accepted   | 2026-09-26 |
| D-014 | Cancellation request persistence        | accepted   | 2026-09-26 |
| D-015 | Orchestration evidence and outcomes     | accepted   | 2026-09-27 |
| D-029 | Stage-level crash resume                | accepted   | 2026-10-13 |
| D-030 | Loopback validation and denied paths    | accepted   | 2026-12-25 |
| D-031 | Project name                            | accepted   | 2026-12-25 |

## D-001: Factory Dust-only v0.1 scope

**Status:** accepted

Build the orchestration core, its HTTP API, and a thin CLI. Defer messaging, dashboards, multiple workers, semantic memory, remote execution, and distributed scheduling.

**Reason:** The first useful proof is a reliable single-worker coding loop. Additional ingress and presentation layers do not validate that loop.

## D-002: Trusted-repository security posture

**Status:** accepted

Treat v0.1 as a local prototype for repositories trusted by the operator. Do not describe command allowlisting or Git worktrees as sandboxing.

**Consequences:** Bind to loopback, allowlist repository roots, sanitize subprocess environments, and document that verification executes edited repository code with host-user privileges. Untrusted repositories require future container or VM isolation.

## D-003: Contract-first dependency direction

**Status:** accepted

Domain and application code define ports. Fastify, Drizzle, OpenAI, Execa, Git, and filesystem code are adapters.

```text
adapters -> application -> domain
adapters -> ports <- application
ports -> domain
```

**Consequences:** SDK and ORM types cannot appear in domain/application public interfaces. All adapters share contract tests.

## D-004: Worktrees precede model access

**Status:** accepted

Validate the repository, capture its base SHA, and create the task worktree before planning or execution can read repository content.

**Reason:** Workspace identity is a security and correctness invariant, not a late feature.

## D-005: Revision and completion semantics

**Status:** accepted

`maxRevisions` counts repair turns after initial execution. Every worker or repair turn is followed by orchestrator-owned verification. Snapshots that pass deterministic verification proceed to frontier review; failed verification returns actionable evidence directly to repair. Completion requires both passing required checks and reviewer approval for the same resulting snapshot.

**Consequences:** The final permitted repair is always verified and, if verification passes, reviewed. Budget exhaustion produces `blocked`, not an exception that loses task history.

## D-006: Single in-process runner

**Status:** accepted

Use one in-process runner with task concurrency fixed at one for v0.1.

**Reason:** This keeps task claiming and local model resource usage understandable while preserving a future scheduler boundary.

## D-007: SQLite driver

**Status:** accepted

Select `better-sqlite3` for v0.1.

**Reason:** It is stable, well understood, and directly supported by Drizzle. Node 24's built-in SQLite API is still less mature and provides no meaningful benefit for this prototype.

**Consequences:** FC-03 will use Drizzle with `better-sqlite3`, enable foreign keys and WAL mode, configure a busy timeout, and keep task transition plus event append in one transaction.

## D-008: Common model API protocol

**Status:** accepted

Use Chat Completions as the v0.1 provider common denominator, with JSON Schema response formats where supported and Zod validation/retry at the application boundary.

**Reason:** OpenAI and LM Studio both expose this protocol, and one normalized protocol is easier to test than partially mapping both Chat Completions and Responses APIs.

**Validated worker:** LM Studio CLI commit `1017bcb`, `qwen/qwen3.5-4b@4bit` in MLX format, loaded with API identifier `qwen3.5-4b`.

**Consequences:** Machine-readable local-model requests must send `reasoning_effort: "none"`. Without it, this model can place schema-valid output in LM Studio's nonstandard `reasoning_content` field while leaving `content` empty. The normalized adapter must validate `content`, preserve usage and finish reason, support tool-call IDs and tool-result messages, and reject malformed or unexpected response shapes.

**Verification:** Strict JSON Schema output, a native `read_file` tool call, and the subsequent tool-result round trip all passed against `http://127.0.0.1:1234/v1/chat/completions` on 2026-09-26.

## D-009: Repository-owned configuration

**Status:** accepted

Repository files may suggest commands or project metadata but may not grant permissions. Operator-owned Factory Dust configuration is the only authority for repository roots, executable commands, allowed paths, environment values, and model roles.

**Consequences:** Snapshot effective policy at task creation. Worker edits cannot change active task permissions.

## D-010: Interrupted task recovery

**Status:** superseded by D-029

On startup, mark tasks left in active states as `blocked` and append a recovery event. Do not automatically resume them in v0.1.

**Reason:** Safe resume requires durable checkpoints for model turns, tool calls, and subprocesses. Preserving evidence and requiring an explicit retry is safer for the first version.

## D-011: Domain serialization and plan authority

**Status:** accepted

Use JSON-safe domain values at all boundaries. Persist timestamps as ISO 8601 UTC strings, represent absent persisted values explicitly as `null`, and validate all identifiers, records, and JSON payloads with Zod.

Plans contain a summary, descriptive steps, and acceptance criteria. They do not own mutable step lifecycle state and cannot grant tool permissions. Factory Dust state and operator policy remain authoritative.

**Reason:** One canonical representation avoids Date/JSON ambiguity across API, database, and model boundaries. Removing model-proposed permissions and decorative step state prevents two competing workflow authorities.

## D-012: Transactional lifecycle persistence

**Status:** accepted

Task creation, claiming, and lifecycle transitions include their corresponding event in the same `TaskRepository` operation. `EventRepository` provides ordered reads and appends for events that do not mutate task lifecycle state.

**Consequences:** Adapters must atomically validate the expected current status, write the next task state, and append the event. Event sequence numbers are assigned by persistence, not models or callers.

## D-013: Operator configuration sources

**Status:** accepted

Use one operator-owned JSON policy file for worktree location, repository allowlisting, path permissions, fixed verification command argv, and default budgets. Use environment variables for server/database settings, provider endpoints and credentials, role model names, and the policy file location.

Repository-owned files cannot grant commands, paths, environment access, or model roles. Relative process paths resolve from the Factory Dust working directory, never from a target repository. Duplicate repository roots and command names are invalid.

**Consequences:** The active configuration is parsed once with Zod and snapshotted for each task. Verification commands are executable-plus-argument arrays rather than shell strings. Factory Dust binds only to `127.0.0.1`, and the local model endpoint must resolve to a loopback hostname in v0.1.

## D-014: Cancellation request persistence

**Status:** accepted

Requesting cancellation atomically sets `cancellationRequestedAt` and appends `task.cancel_requested` without changing task status. The runner observes the request, aborts active work, and then transitions the task to `cancelled` with its terminal event. Repeated requests are idempotent.

Lifecycle events cannot be appended through the general event repository; they must use task creation, cancellation-request, or transition operations. Startup recovery may transition any previously active task to `blocked`.

**Reason:** Cancellation requests race with model calls and subprocesses. Persisting intent separately from the observed terminal state preserves an accurate audit trail and keeps task state plus lifecycle events atomic.

## D-015: Orchestration evidence and outcomes

**Status:** accepted

Every `FactoryError` with code `budget_exhausted` transitions the task to `blocked`, because exhaustion is an operator budget outcome rather than a system fault. Cancellation transitions to `cancelled`; ordinary non-cancellation errors transition to `failed`.

Independent verification runs every command in the task's snapshotted policy. The orchestrator recaptures the workspace after those commands and proceeds only when the snapshot still matches; verification-time mutation is failed, repairable evidence. The reviewer receives one canonical complete-diff string, and the final `diffHash` is SHA-256 of the exact UTF-8 bytes in that string. A task deadline is fixed once when the task is claimed and is reused for every operation and agent call.

Runtime construction and complete-diff collection are injected application boundaries so application and domain code do not depend on concrete model, tool, filesystem, or process adapters. A task-scoped runtime may supply an audited `ToolRegistry`; persistence of its tool calls remains that registry's responsibility rather than an agent-service concern.

**Consequences:** Models cannot choose lifecycle outcomes. Verification evidence, final hashes, run records, and transition events are orchestrator-owned and deterministically linked to the task's persisted policy, budgets, and final snapshot.

## D-015: Orchestration failure, verification, and diff semantics

**Status:** accepted

Orchestration owns every lifecycle decision and maps terminal causes deterministically: any `FactoryError` with code `budget_exhausted` transitions the current active status to `blocked` because it reflects an operator budget rather than a system fault; cancellation transitions to `cancelled`; every other non-cancellation error transitions to `failed`. The task deadline is fixed once when the runner claims the task and passed to each role.

Independent verification runs every command in the snapshotted policy in configured order. After verification, orchestration recaptures the workspace snapshot; if it differs from the snapshot the commands ran against, the evidence is marked failed with an explicit snapshot-stability command and follows the repair path. The reviewer receives one canonical complete-diff string, and the final `diffHash` is the SHA-256 of exactly those UTF-8 bytes.

**Reason:** Persistence cannot enforce transition/event pairing or budget-cause classification, and verification commands may mutate the workspace. Fixing these semantics in one place keeps lifecycle state authoritative and prevents a passing verification from describing a workspace that no longer exists.

**Consequences:** Application orchestration depends only on injected ports and application services. Runtime construction (policy-bound worker, verification runner, tool registry) and complete-diff collection are injected application boundaries, so `src/domain` and `src/application` never import concrete adapters. Non-revision budget exhaustion ends as `blocked`, not `failed`.

## D-016: Local HTTP transport contract

**Status:** accepted

Fastify delegates to an injected task service. Shared, framework-independent Zod schemas under `src/contracts/http.ts` define HTTP inputs and responses for both API and CLI. Creation returns HTTP 201 and a task; reads return 200; cancellation returns 202 and the task with persisted cancellation intent. Event reads use an exclusive `afterSequence` cursor (default absent) and `limit` (default 100, maximum 1,000), returning `{ events, nextSequence }`.

Errors use `{ error: FactoryErrorData }`: invalid input 400, denied policy 403, unknown resource 404, conflicts/invalid transitions 409, excessive body size 413, unsupported media 415, and other failures 500 with generic internal-error content. Request validation is separate from response validation so malformed service output is a server error. The default request body limit is 64 KiB. No client-supplied policy or permissions are accepted.

The startup helper always binds `127.0.0.1`; transport construction is separate from listening and from runner/model/database composition. HTTP submission persists a queued task; cancellation acknowledges intent rather than claiming immediate completion.

## D-017: Thin command-line client

**Status:** accepted

The CLI supports `submit`, `status`, `events`, and `cancel` through HTTP only, using shared Zod transport schemas. It prints one JSON response to stdout; errors go to stderr. Exit codes are 0 for successful requests (including reading a failed task), 2 for invalid command arguments, and 1 for transport, server, or response-validation failures. It never starts an orchestrator or accesses a task database or target repository.

The default API origin is `http://127.0.0.1:4040`; `--url` may select another HTTP port on literal IPv4 loopback. Redirects are rejected. Requests have a 30-second deadline and are never automatically retried, to avoid duplicate task submission. Event retrieval reads one page and exposes the server cursor. Cancellation reports persisted intent. Wait/polling is deferred because it is optional in FC-10.

## D-018: Production composition and acceptance boundaries

**Status:** accepted

The composition root opens/migrates SQLite, constructs policy-bound tools and role services, reconciles interrupted tasks before serving requests, and starts one runner. Shutdown stops dequeuing, aborts and awaits active work, then closes persistence. Context and diff ports receive the persisted task so collectors use its policy/budgets, not mutable configuration. Planner context is a bounded listing of readable tracked paths; workers retrieve file contents through granted tools. Complete review diffs must not be truncated or omit tracked changes.

Tool calls are persisted through a task-scoped registry decorator. Provider usage is aggregated per role invocation when available. Run records store bounded role outputs rather than raw provider payloads. The task deadline aborts all workflow operations, not only model calls. Passing verification must identify the captured snapshot and cover every configured command; workspace snapshots are checked before and after review. Changed snapshots fail closed rather than completing on stale evidence.

Real-provider acceptance requires explicit operator provider/model/policy configuration and at least five measured milestone runs. Availability of LM Studio alone does not pass that gate.

## D-019: Configurable OpenAI-compatible provider capabilities

**Status:** accepted

The frontier planner/reviewer provider stays on the single Chat Completions protocol (D-008), but endpoint behavior is described by an explicit capability profile: `structuredOutput` (`json_schema` or `json_object`), `reasoningEffort` (send `reasoning_effort` or omit it), and `maxTokensField` (`max_completion_tokens` or `max_tokens`). `FRONTIER_PROVIDER` selects a preset (`openai`, `deepseek`, `anthropic`, `custom`) that supplies defaults for base URL and capabilities; `FRONTIER_BASE_URL`, `FRONTIER_API_KEY`, and the capability variables override them. `FRONTIER_API_KEY`/`FRONTIER_BASE_URL` take precedence, with the former `OPENAI_API_KEY`/`OPENAI_BASE_URL` retained as fallbacks. The local worker provider carries the same capability profile, defaulting to strict JSON schema and `reasoning_effort`.

In `json_schema` mode the adapter sends strict JSON-schema structured output and strict tool schemas. In `json_object` mode it sends `response_format: { type: "json_object" }`, omits `reasoning_effort` and tool strictness, and appends a JSON-only system instruction so JSON-mode providers receive the required cue. Zod validation of model output remains the final authority, so a provider that returns schema-invalid JSON fails as `malformed_model_output` rather than mutating lifecycle state.

**Reason:** DeepSeek, Anthropic's OpenAI-compatibility layer, and other OpenAI-compatible endpoints accept the Chat Completions shape but not OpenAI's strict structured-output fields. One capability-describing adapter supports them without a second protocol or per-provider forks.

**Consequences:** Non-OpenAI frontier providers are configuration, not new adapters. Strict structured-output guarantees are weaker in `json_object` mode and rely on prompt plus Zod validation. The plan's one-protocol constraint and D-008 remain in force.

## D-020: Worker tool calls take precedence over structured completion

**Status:** accepted

The worker role offers tools on every turn and therefore must not also request structured output. Requesting `response_format` together with `tools` suppressed tool calls on the LM Studio worker (verified directly: the same prompt calls `write_file` with tools alone, but returns an empty stop with strict structured output plus tools). The worker now sends `structuredOutput: null` and extracts its completion summary from the final stop content, accepting either the legacy `{"summary": "..."}` JSON or plain text (length-bounded). Planner and reviewer remain tool-free and keep strict structured output.

**Reason:** A tool-using turn and a grammar-constrained structured-output turn are mutually exclusive on some OpenAI-compatible servers. Tool use is the worker's purpose, so it wins.

**Consequences:** Worker summaries are no longer schema-enforced and rely on length-bounded, non-empty content. Tool schema strictness is unaffected. This behavior is provider-general and does not weaken the planner/reviewer structured-output guarantees.

## D-021: Model-facing run_verification captures its own snapshot

**Status:** accepted

The `run_verification` tool input is `{ commandNames }` only. The registry captures the current workspace snapshot itself through an injected `captureSnapshot` provider before running the snapshotted commands. Previously the tool required a `WorkspaceSnapshot` (hash and timestamp) argument that a model cannot produce, so any model call to it failed validation.

**Reason:** A model cannot know the orchestrator's content hash or capture time. Verification is orchestrator-owned; the tool should present only model-knowable inputs.

**Consequences:** `CentralToolRegistry` takes an optional `captureSnapshot` provider; production composition supplies the workspace manager. The tool fails with `tool_error` if no provider is configured. Orchestration still runs independent, authoritative verification after every worker turn regardless of whether the model invokes this tool.

## D-022: Recoverable worker tool errors return to the model

**Status:** accepted

When a worker tool call fails with a recoverable `FactoryError` (`invalid_input`, `policy_denied`, `tool_error`, or `verification_failed`), the worker returns the error as the tool result message and lets the model continue adapting within its turn budget. Fatal codes (`cancelled`, `timeout`, `budget_exhausted`, `malformed_model_output`, `provider_error`, `workspace_error`, `persistence_error`, `internal_error`) still abort the worker run.

**Reason:** A real pilot showed the local model asking `run_verification` for a command outside the snapshot; the first such mistake terminated the whole task. Real models make recoverable tool mistakes and need the feedback loop to self-correct.

**Consequences:** Ungranted or malformed tool requests are never executed but are reported back, preserving the permission boundary. Repeated mistakes are bounded by `maxModelTurnsPerRole` and tool-call budgets rather than failing immediately. Fatal infrastructure and cancellation errors remain terminal.

## D-023: Targeted edit_file tool for the worker

**Status:** accepted

Add a model-facing `edit_file` tool that replaces an exact `oldString` with `newString` in one permitted UTF-8 file, optionally across all occurrences (`replaceAll`). It enforces the same path, extension, symlink, and size policy as `write_file`, requires a present and (unless `replaceAll`) unique `oldString`, and writes atomically. `write_file` remains for whole-file creation.

**Reason:** A real pilot on a 72 KB `index.html` forced the local worker to read and then re-emit the entire file through `write_file`, which exceeded the model's output limit and failed. Real edits are usually small and targeted; reproducing whole files is neither reliable nor affordable for local models.

**Consequences:** `ToolNameSchema` is pattern-based, so no domain enum change is required; the tool is gated by the operator policy's `allowedTools` and `writableExtensions`. Worker prompts/tool definitions now offer `edit_file`, and the worker system guidance should prefer it for targeted changes. `write_file` remains available for new files.

## D-024: Operator verification must detect whole-file replacement

**Status:** accepted

Acceptance commands must assert preserved structure, not only the presence of the desired change. A string-presence check can be satisfied by a model that replaces an entire file with a fabricated stub. For the portfolio pilot the gate now also requires a minimum file size and the presence of original content markers, in addition to the new resume links and the PDF. For existing-file edits, operators should prefer `edit_file` and may omit `write_file` from `allowedTools` so a worker cannot clobber a file it never read.

**Reason:** A pilot worker with `read_file` disabled fabricated an entire 72 KB `index.html` from scratch (1,101 bytes of placeholder HTML) that still contained the required strings. Only failure of an unrelated tool call prevented that stub from being treated as success.

**Consequences:** Verification quality is the operator's responsibility and is the real guardrail against destructive edits. `edit_file` plus structural regression checks are the safe default for editing existing files; `write_file` remains available where whole-file creation is genuinely needed. Worktrees limited the blast radius (the source checkout was untouched), but a passing gate must not be a false positive.

## D-025: Worker tool-failure circuit breaker

**Status:** accepted

A worker run aborts with `malformed_model_output` after `maxConsecutiveToolFailures` (default 5) consecutive recoverable tool errors; any successful tool call resets the counter. The limit is a `WorkerServiceOptions` value.

**Reason:** D-022 returns recoverable tool errors to the model so it can adapt, but a weak model loops instead of adapting. A pilot worker made 17 failed calls across 22 requests and its repair turn ran more than 25 minutes before the harness timeout. `maxModelTurnsPerRole` alone permits ~90 minutes of looping at minutes per turn.

**Consequences:** Non-converging models fail fast as `failed` rather than consuming the full time budget. Legitimate retry loops are still allowed up to the limit, and the counter resets on progress, so a single recovery does not accumulate toward the limit. The bound is per worker run (per execution/repair turn).

## D-026: Worker prompt exposes exact tool and command names

**Status:** accepted

`WorkerInput` carries `verificationCommands` (the snapshotted command names, owned by orchestration). The worker system prompt lists the exact allowed tool names from the registry and the exact allowed verification command names, and instructs the model to use only those names, prefer `edit_file` for targeted changes, and avoid reading whole files when the objective provides the exact text.

**Reason:** A pilot showed the local worker inventing a verification command (`grep`) and misusing tool arguments. The model was never told which names were valid, even though Factory Dust knows them exactly.

**Consequences:** This is a harness-level improvement that helps any worker model without changing the security boundary (the registry still denies anything not allowed). The prompt grows slightly; the lists are bounded by policy. `WorkerInput` is an application-internal contract, so orchestration now passes the snapshotted command names.

## D-027: Local web UI as a static API client

**Status:** accepted

Add a post-v0.1 local test UI served by the existing Fastify server: a dependency-free static page at `/` (with `/ui.js` and `/ui.css`) that talks only to the JSON API. It supports listing tasks, submitting a task, viewing a task's ordered events, cancelling, and saving scenario presets in browser `localStorage`. Real-time updates use polling, not SSE.

Two read-only endpoints are added: `GET /tasks?limit=<1..200>` returns `{ tasks }` (most recent first) and `GET /repositories` returns `{ repositories: [{ root, allowedTools, verificationCommands }] }` from operator configuration. `TaskService` gains `listTasks`, backed by a new `TaskRepository.listRecent` method. The task list is truncated to a bounded limit.

The UI contains no orchestration logic, holds no credentials, binds to loopback only, and has no authentication — like the API, any local process can submit tasks. Static assets are embedded in `src/adapters/api/ui.ts` to avoid a build-copy step or a static-file dependency.

## D-028: Task-budgeted workspace snapshots

**Status:** accepted

Workspace snapshot capture receives the task's persisted budgets. Git status and untracked-path output are bounded by `maxOutputBytes`, each staged or unstaged diff is bounded by `maxDiffBytes`, each untracked regular file is bounded by `maxFileBytes`, and the total bytes hashed for one snapshot are bounded by `maxDiffBytes + maxOutputBytes`. Untracked regular files are hashed as streams rather than loaded wholly into memory. Exceeding any limit produces `budget_exhausted` and cannot yield a partial snapshot.

**Reason:** Snapshot capture is part of the completion and verification boundary, but it previously buffered unbounded Git output and every untracked file. Reusing the persisted task budgets keeps limits operator-owned without introducing incompatible persisted fields.

**Consequences:** `WorkspaceManager.captureSnapshot` takes `TaskBudgets`; orchestration and task-scoped tool composition must supply the task's snapshotted budgets. Snapshot hashes retain their existing format for inputs within the limits.

## D-029: Stage-level crash resume

**Status:** accepted

On startup, every task left in an active status is reconciled before the API serves requests. Agent runs and tool calls still marked `running` for that task are marked `failed` with a retryable interruption error. The task is then cancelled (if cancellation was requested), resumed, or blocked.

Resume granularity is the workflow stage. Interrupted model turns, tool calls, and verification commands are never continued; the interrupted stage restarts from its beginning using only persisted state (task row, agent runs, verification runs, and events). No persisted fields or migrations are added.

| Interrupted status | Required persisted state                                            | Resume action                                              |
| ------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| `preparing`        | none                                                                | prepare the workspace again                                |
| `planning`         | workspace                                                           | run the planner again                                      |
| `executing`        | workspace, plan                                                     | run the worker again against the current worktree          |
| `revising`         | workspace, plan, latest `task.revision_requested` for this revision | run the repair turn again with the persisted feedback      |
| `verifying`        | workspace, plan, completed worker run for this revision             | reuse saved evidence for this revision, else verify again  |
| `reviewing`        | workspace, plan, completed worker run, saved evidence               | review again; existing pre/post-review snapshot checks run |

Every stage after `preparing` requires the persisted workspace to pass managed-worktree validation through a budgeted snapshot capture. When saved verification evidence is reused (`verifying`) or reviewed (`reviewing`), the current snapshot must equal the evidence snapshot hash. Edits left by an interrupted worker turn are kept; they remain subject to independent verification and review of the complete diff, so they cannot complete a task unverified.

Resume attempts are limited by the operator policy field `recovery.maxResumeAttempts` (0-5, default 1), counted from `task.resumed` events. `0` restores D-010 behavior. The task deadline is preserved as an active-time budget: elapsed time is the sum of each run segment from claim or resume to the last event before the next resume; the resumed run receives the remaining `taskTimeoutMs`. No remaining time blocks the task with `budget_exhausted`.

A resumed task gets a non-lifecycle `task.resumed` event (status unchanged) and runs before queued tasks. A task that cannot resume is blocked with `task.recovered` carrying `previousStatus` and a `reason`, and failure data describing why.

**Reason:** D-010 deferred resume until durable checkpoints existed. Stage boundaries are already durable checkpoints: each transition persists the state the next stage needs, and verification plus review gate any worktree state. Restarting a stage costs at most one repeated model turn; continuing a turn would need provider-side conversation checkpoints.

**Consequences:** `RunRepository` gains read methods for the latest agent run and the verification run of a revision, and a bulk interruption update. `SingleConcurrencyTaskRunner` accepts resume entries. Known limitations: subprocesses orphaned by a killed service are not tracked or killed; a crash after worktree creation but before the `planning` transition fails on resume with a workspace conflict; elapsed time after the last event before a crash is not charged.

**Supersedes:** D-010

## D-030: Loopback request validation and case-insensitive denial

**Status:** accepted

The HTTP server rejects, with 403 `policy_denied`, every request whose `Host` is not `127.0.0.1` or `localhost` (any port), and every request that carries an `Origin` other than `http://<Host>`. This applies to all routes, including the UI and unknown routes.

Denied paths are matched without regard to letter case on every platform, in the path guard, file search, and Git diff. The path guard also ignores Unicode normalization form; ripgrep and Git do not, so a non-ASCII denied path must be spelled as it is stored on disk to be excluded from search and diff output. Denied paths are literal prefixes; glob characters in them have no special meaning. Readable and writable paths remain case-sensitive.

**Reason:** Binding to loopback does not stop a web page from reaching the API through DNS rebinding. Default macOS and Windows filesystems are case-insensitive, so a case-sensitive deny list can be bypassed by changing the case of a path.

**Consequences:** Reverse proxies and custom hostnames in front of the API are unsupported. On case-sensitive filesystems, denying `secrets` also denies `Secrets`. This is not authentication: any local process can still submit tasks (B-12).

## D-031: Project name

**Status:** accepted

The project is named Factory Dust; it was previously named Factory Core. The package is `factory-dust` and the exported version constant is `FACTORY_DUST_VERSION`. `FACTORY_*` environment variables, `factory.policy.json`, the default database path, and the `factory/` branch prefix are unchanged.

**Reason:** The operator chose the public name before the first release.

**Consequences:** Existing local configuration, databases, and worktrees keep working.

## Decision Template

```markdown
## D-NNN: Short title

**Status:** proposed | accepted | superseded

State the decision.

**Reason:** Explain the tradeoff briefly.

**Consequences:** List constraints created by this decision.

**Supersedes:** D-NNN, if applicable.
```
