# Factory Dust Progress

This is the shared execution board. Update it when claiming, handing off, blocking, or completing work.

## Status Values

- `ready`: dependencies are complete; unclaimed
- `waiting`: one or more declared dependencies are incomplete
- `claimed`: one agent owns the package
- `blocked`: cannot proceed; blocker is recorded
- `review`: implementation complete; integration review pending
- `done`: merged/integrated and acceptance checks pass

## Work Packages

| ID    | Package                                  | Status | Owner                     | Depends On                 | Branch/Worktree   | Last Update | Notes                                                                                        |
| ----- | ---------------------------------------- | ------ | ------------------------- | -------------------------- | ----------------- | ----------- | -------------------------------------------------------------------------------------------- |
| FC-00 | Repository skeleton                      | done   | OpenCode (integration)    | -                          | current workspace | 2026-09-26  | All quality gates pass                                                                       |
| FC-01 | Domain and protocol contracts            | done   | OpenCode (integration)    | FC-00                      | current workspace | 2026-09-26  | Schemas and ports frozen                                                                     |
| FC-02 | Configuration and policy                 | done   | OpenCode (integration)    | FC-01                      | current workspace | 2026-09-26  | Operator policy and loader complete                                                          |
| FC-03 | Persistence and event store              | done   | persistence agent         | FC-01                      | current workspace | 2026-09-26  | SQLite repositories and migration complete                                                   |
| FC-04 | Workspace manager                        | done   | workspace agent           | FC-01                      | current workspace | 2026-09-26  | Git worktree lifecycle and snapshots complete                                                |
| FC-05 | Tool runtime and path policy             | done   | tools agent               | FC-01, FC-04               | current workspace | 2026-09-27  | Constrained tools and verification complete                                                  |
| FC-06 | Model gateway                            | done   | model agent               | FC-01                      | current workspace | 2026-09-26  | Chat Completions adapters and fake complete                                                  |
| FC-07 | Agent roles                              | done   | roles agent               | FC-01, FC-06               | current workspace | 2026-09-27  | Bounded planner/worker/reviewer roles complete                                               |
| FC-08 | Orchestration and runner                 | done   | OpenCode (integration)    | FC-03, FC-04, FC-05, FC-07 | current workspace | 2026-09-27  | Task service, workflow, and runner complete                                                  |
| FC-09 | HTTP API                                 | done   | OpenCode (integration)    | FC-01, FC-02, FC-03, FC-08 | current workspace | 2026-09-28  | Four endpoints, shared schemas, loopback listener, and API tests complete                    |
| FC-10 | CLI                                      | done   | OpenCode (integration)    | FC-09                      | current workspace | 2026-09-28  | HTTP-only commands and compiled entry point verified                                         |
| FC-11 | End-to-end acceptance                    | done   | OpenCode (integration)    | FC-00 through FC-10        | current workspace | 2026-09-28  | Real DeepSeek + LM Studio milestone passed 5/5; composition, E2E, runbook complete           |
| FC-12 | Local web UI (post-v0.1)                 | done   | OpenCode (integration)    | FC-09                      | current workspace | 2026-09-29  | Static API-client UI at `/`; adds `GET /tasks`, `GET /repositories`, `TaskService.listTasks` |
| FC-13 | Bounded workspace snapshots              | done   | OpenCode (integration)    | FC-04, FC-08               | current workspace | 2026-10-06  | Git output and streamed untracked-file hashing are bounded by persisted task budgets         |
| FC-14 | Stage-level crash resume                 | done   | Claude Code (integration) | FC-08, FC-13               | current workspace | 2026-10-13  | D-029: interrupted tasks resume at their stage start; supersedes D-010 startup blocking      |
| FC-15 | Open-source release blockers             | done   | Claude Code (integration) | FC-14                      | current workspace | 2026-12-25  | License, README, D-030, and `edit_file` literal replacement                                  |
| FC-16 | Rename to Factory Dust                   | done   | Claude Code (integration) | FC-15                      | current workspace | 2026-12-25  | D-031                                                                                        |
| FC-17 | CI, architecture diagram, benchmark plan | review | Claude Code (integration) | FC-16                      | current workspace | 2026-12-25  | Uncommitted; awaiting operator review                                                        |

## Integration Gates

| Gate                                  | Status | Evidence                                                                                     | Approved By            | Date       |
| ------------------------------------- | ------ | -------------------------------------------------------------------------------------------- | ---------------------- | ---------- |
| Gate 0: Contracts frozen              | passed | D-001 through D-021; domain tests                                                            | OpenCode (integration) | 2026-09-28 |
| Gate 1: Adapters conform              | passed | Adapter suites pass in 100-test gate                                                         | OpenCode (integration) | 2026-09-27 |
| Gate 2: Security boundary tested      | passed | Adversarial path/worktree/subprocess suites; `docs/runbook.md` trusted-repository limitation | OpenCode (integration) | 2026-09-28 |
| Gate 3: Deterministic workflow passes | passed | FC-08 workflow/runner/reconciler suite in 115-test gate                                      | OpenCode (integration) | 2026-09-27 |
| Gate 4: Interfaces pass               | passed | API/CLI, migration, and reconciliation suites pass in 148-test gate                          | OpenCode (integration) | 2026-09-28 |
| Gate 5: Milestone repeats             | passed | 5/5 real DeepSeek + LM Studio runs completed, rev 0, ~8-10s each                             | OpenCode (integration) | 2026-09-28 |

## Active Blockers

| ID  | Blocks | Description        | Owner | Opened | Resolution                                                                                                |
| --- | ------ | ------------------ | ----- | ------ | --------------------------------------------------------------------------------------------------------- |
| -   | -      | No active blockers | -     | -      | Resolved 2026-09-28: operator supplied DeepSeek credentials and a sandbox policy; 5/5 real runs completed |

## Handoff Log

Add newest entries first.

### 2026-12-25 — FC-17 CI, architecture diagram, and benchmark plan

- **Status:** review. Added a GitHub Actions workflow that runs `pnpm check` on pushes and pull requests, a README architecture diagram and CI badge, a new package description, and a benchmark plan.
- **Files:** `.github/workflows/ci.yml`, `README.md`, `package.json`, `docs/benchmark.md`, and this board.
- **Verification:** the committed code passed install, format, lint, typecheck, 220 tests, and build in a clean `node:24` Linux container. The workflow itself has not run on GitHub.
- **Decisions:** none.
- **Follow-up:** record a real demo and run the benchmark. In the local task database, the three real tasks that entered a repair revision all ended `blocked`, so a successful real repair has not been shown yet.

### 2026-12-25 — FC-16 rename to Factory Dust

- **Status:** done. Renamed the project from Factory Core in code, tests, prompts, UI, CLI, and documentation. Work package IDs keep the `FC-` prefix.
- **Files:** every file containing the old name; `docs/factory-core-*.md` moved to `docs/factory-dust-*.md`.
- **Verification:** `pnpm check` passed on Node 24.14.1: 19 test files, 220 tests.
- **Decision:** D-031.
- **Follow-up:** none.

### 2026-12-25 — FC-15 open-source release blockers

- **Status:** done. Added the MIT license and a user-facing README. `edit_file` now writes `$` sequences literally. Denied paths match regardless of case in the path guard, file search, and Git diff; the path guard also ignores Unicode normalization form. The API rejects foreign `Host` and `Origin` headers.
- **Files:** `LICENSE`, `README.md`, `package.json` (license field), `src/adapters/tools/{path-guard,tool-registry}.ts`, `src/adapters/api/server.ts`, `test/tools/tool-runtime.test.ts`, `test/api/server.test.ts`, `docs/{http-api,runbook,DECISIONS}.md`, and this board.
- **Verification:** `pnpm check` passed on Node 24.14.1: 19 test files, 220 tests. The real-model Gate 5 procedure was not repeated.
- **Decision:** D-030.
- **Follow-up:** dependency advisories reported by `pnpm audit`, CI, `SECURITY.md`, and `CONTRIBUTING.md`.

### 2026-10-13 — FC-14 stage-level crash resume

- **Status:** done. Startup reconciliation now marks interrupted agent runs and tool calls `failed`, then cancels, resumes, or blocks each active task. A resumed task gets a `task.resumed` event and restarts its interrupted stage from persisted state ahead of queued work. Saved verification evidence is reused only for an unchanged snapshot. The deadline is charged by active time, so downtime is free. Non-resumable tasks are blocked with a `task.recovered` reason and failure data. Operator policy `recovery.maxResumeAttempts` (0-5, default 1) limits resumes; `0` restores the v0.1 blocking behavior.
- **Files:** `src/domain/events.ts`, `src/ports/persistence.ts`, `src/adapters/persistence/run-repository.ts`, `src/application/tasks/{reconciler,runner,workflow}.ts`, `src/config/{schema,load}.ts`, `src/bootstrap/factory.ts`, `factory.policy.example.json`, `test/tasks/{recovery,service-runner}.test.ts`, `test/tasks/fakes.ts`, `test/persistence/repositories.test.ts`, `test/config/load.test.ts`, `test/acceptance/factory.test.ts`, `docs/runbook.md`, `docs/DECISIONS.md`, and this board.
- **Verification:** `pnpm check` passed on Node 26.7.0 (project targets Node 24): 19 test files, 202 tests. New coverage: history/deadline segments, every stage's resume and block paths, interrupted-run marking, per-task isolation of unreadable event history, workflow resume without replan/re-execute/re-verify, runner resume ordering and deadlines, SQLite run lookups and interruption, recovery config bounds, and full-stack Git+SQLite crash/resume while `reviewing` and `executing`. Temporary mutations of the snapshot check, elapsed-time charge, evidence reuse, and feedback revision match each fail the suite.
- **Decision:** D-029 (supersedes D-010). Decision index updated for D-010/D-029; index rows for D-016 through D-028 were already missing and remain so.
- **Known limitations:** an interrupted model turn is repeated, not continued; orphaned subprocesses from a killed service are not tracked; a crash between worktree creation and the `planning` transition fails on resume with a workspace conflict; time after the last pre-crash event is not charged. A worker run that completed just before a crash in `executing`/`revising` is rerun rather than adopted. The stale runbook notes about untracked-file buffering and Gate 5 were corrected in this checkpoint.

### 2026-10-06 — FC-13 bounded workspace snapshots

- **Status:** done. Workspace snapshots now receive the task's persisted budgets, bound Git status/path/diff output, reject oversized individual or aggregate untracked content, and stream regular-file content into the existing deterministic hash format.
- **Files:** `src/ports/workspace.ts`, `src/adapters/workspace/git-workspace-manager.ts`, `src/application/tasks/workflow.ts`, `src/bootstrap/factory.ts`, `test/workspace/git-workspace-manager.test.ts`, `test/tasks/fakes.ts`, `test/tasks/workflow.test.ts`, `docs/DECISIONS.md`, `docs/PROGRESS.md`.
- **Verification:** Node 24 `pnpm check` passed: 18 test files, 169 tests. Focused workspace/workflow suite passed 28 tests, including file, aggregate, and Git-output limit failures plus legacy hash compatibility and task-budget propagation.
- **Decision:** D-028.
- **Known limitations:** no new persisted budget fields were added; the aggregate ceiling is derived from `maxDiffBytes + maxOutputBytes`, and untracked entry count is indirectly bounded by the byte-limited Git path listing.

### 2026-09-29 — FC-12 local web UI

- **Status:** done. Added a dependency-free test console served by the existing Fastify server at `/` (assets `/ui.js`, `/ui.css`): task list, submit form (repository dropdown, base ref, objective), live event timeline, cancel, and `localStorage` scenario presets. Polling every 2s.
- **API additions:** `GET /tasks?limit=` (recent first, 1–200, default 50) and `GET /repositories` (allowlisted roots with allowed tool/command names). `TaskService.listTasks` backed by `TaskRepository.listRecent`; shared schemas in `src/contracts/http.ts`.
- **Files:** `src/adapters/api/ui.ts`, `src/adapters/api/server.ts`, `src/bootstrap/factory.ts`, `src/application/tasks/task-service.ts`, `src/ports/persistence.ts`, `src/adapters/persistence/task-repository.ts`, `src/contracts/http.ts`, `test/api/server.test.ts`, `test/persistence/repositories.test.ts`, `test/tasks/fakes.ts`, `docs/http-api.md`, `docs/runbook.md`, `docs/DECISIONS.md`, `docs/PROGRESS.md`.
- **Verification:** `pnpm check` green (see below); API tests cover the task list, repository options, and served UI assets with a restrictive CSP.
- **Decision:** D-027. No auth; loopback-only.
- **Follow-up:** worktree browser and SSE remain deferred.

### 2026-09-28 — Worker prompt exposes exact names (D-026)

- **Status:** done. The worker system prompt now lists the exact allowed tool names (from the registry) and the exact allowed verification command names (from the task policy), and instructs the model to use only those names, prefer `edit_file`, and skip whole-file reads when the objective gives the exact text. `WorkerInput` carries `verificationCommands`; orchestration supplies the snapshotted names.
- **Files:** `src/application/agents/worker.ts`, `src/application/tasks/workflow.ts`, `test/agents/agent-services.test.ts`, `docs/DECISIONS.md`, `docs/runbook.md`, `docs/PROGRESS.md`.
- **Verification:** `pnpm check` passed: 18 test files, 163 tests. qwen pilot re-run completed in 109s with an exact 2-line diff (both link styles preserved).
- **Decision:** D-026.
- **Operator note:** if a local model replies in prose instead of calling tools, confirm its tool-use template is enabled in LM Studio (documented in `docs/runbook.md`).

### 2026-09-28 — Worker tool-failure circuit breaker (D-025)

- **Status:** done. A worker run now aborts with `malformed_model_output` after `maxConsecutiveToolFailures` (default 5) consecutive recoverable tool errors; any successful tool call resets the counter. The limit is a `WorkerServiceOptions` value.
- **Reason:** D-022 lets weak models loop on tool errors; the Gemma evaluation made 17 failed calls in 22 requests and spun for >25 minutes. This fails fast instead of consuming the time budget.
- **Files:** `src/application/agents/worker.ts`, `test/agents/agent-services.test.ts`, `docs/DECISIONS.md`, `docs/PROGRESS.md`.
- **Verification:** `pnpm check` passed: 18 test files, 162 tests.

### 2026-09-28 — Worker model evaluation: gemma-4-e4b vs qwen3.5-4b

- **Status:** evaluated `google/gemma-4-e4b` (MLX 4-bit) as the worker; reverted to `qwen3.5-4b`.
- **Findings:** correct `edit_file` tool call in the small-context probe (~4.5s). One run completed (236s) but silently dropped the first link's inline `style` attribute. A two-run attempt stalled: the first task reached revision 1 and its repair turn was still running after ~25 minutes, with **22 tool calls of which 17 failed** — Gemma loops on recoverable tool errors (D-022) and each turn is slow on the 72 KB context. The run was killed at the 30-minute timeout.
- **Verdict:** slower than qwen (~4.5 min/turn) and non-converging on tool errors; not a better worker for this repo.
- **Restored:** `LOCAL_WORKER_MODEL=qwen3.5-4b`; interrupted tasks reconciled to `blocked`.
- **Follow-up proposal:** D-022 made tool errors recoverable, which lets a weak model loop. Add a tool-failure circuit breaker (cap consecutive/duplicate tool failures per worker run) before trusting any new worker model.

### 2026-09-28 — Worker model evaluation: Bonsai 27B ternary vs qwen3.5-4b

- **Status:** done. Evaluated `prism-ml/bonsai-27b` (LM Studio) as the worker and reverted to `qwen3.5-4b`.
- **Findings:** Bonsai emits correct tool calls in small context (~9s, ~21 tok/s) but is CPU-bound in LM Studio: a 72 KB context did not return even a 10-token answer within 150s and timed out the model call (>150s). With `read_file` removed to shrink context, Bonsai hallucinated an entire fabricated `index.html` (1,101 bytes replacing 72,190) via `write_file`; and in a second run its first action was a malformed `run_verification` call. qwen3.5-4b completed the same task 3/3 at ~76–100s.
- **Verdict:** Bonsai is not currently usable as the worker here without GPU-accelerated prefill and better tool-schema adherence.
- **Changes kept:** D-022 (recoverable tool errors), D-023 (`edit_file`), D-024 (verification must detect whole-file replacement), plus a hardened `scripts/verify.mjs` committed to the portfolio repo (`64f8841`).
- **Restored:** `LOCAL_WORKER_MODEL=qwen3.5-4b`; `modelTimeoutMs` back to 180000; portfolio policy keeps `read_file`+`edit_file` and omits `write_file`.
- **Verification:** qwen re-run completed 3/3 after the changes; `pnpm check` green.

### 2026-09-28 — FC-05/FC-07 hardening from real pilot (portfolio site)

- **Status:** done. Piloted the résumé-link task against the real static portfolio repo: **3/3 completed**, revision 0, ~76–81s per run, 3 model calls and 4–6 tool calls, source checkout clean, and the resulting worktree passed the operator verification independently.
- **Fixes forced by the pilot:**
  - D-022: recoverable worker tool errors (`invalid_input`, `policy_denied`, `tool_error`, `verification_failed`) are returned to the model instead of failing the task; fatal codes still terminate.
  - D-023: added the `edit_file` tool (targeted `oldString`/`newString`, optional `replaceAll`, atomic, policy-gated). `write_file` required rewriting a 72 KB `index.html` and exceeded the local model's output limit.
  - Worker prompt now prefers `edit_file` and returns a plain-text summary.
- **Files:** `src/application/agents/worker.ts`, `src/adapters/tools/tool-registry.ts`, `test/agents/agent-services.test.ts`, `test/tools/tool-runtime.test.ts`, `docs/DECISIONS.md`, `docs/PROGRESS.md`, and the gitignored `factory.policy.json`.
- **Operator setup in the portfolio repo (committed there as `09f7283`):** copied `media/Srinivas_Vijayakumar_resume_light.pdf`, added `.gitignore` (`.DS_Store`), and added `scripts/verify.mjs` (the dependency-free acceptance gate).
- **Verification:** `pnpm check` passed: 18 test files, 161 tests.
- **Decisions:** D-022, D-023.
- **Follow-up:** worktree cleanup/GC is still manual; `search_files` still needs `rg`. The subjective "Selected work" redesign remains a human task.

### 2026-09-28 — FC-11 real acceptance (DeepSeek + LM Studio)

- **Status:** done. Ran the real milestone against a trusted sandbox repository with DeepSeek (`deepseek-chat`) as planner/reviewer and LM Studio (`qwen3.5-4b`) as worker. Gate 5: **5/5 completed**, revision 0, ~8-10s per run, 3 model calls and 3-4 tool calls each; the source checkout stayed clean and each run left an inspectable worktree containing the edit.
- **Fixes found only by the real run:**
  - `.env` is now auto-loaded by `pnpm start` (`src/bootstrap/env.ts`); previously only real environment variables were read.
  - JSON-object mode (`json_object`) now includes the JSON Schema in the prompt; DeepSeek otherwise invented its own shape and failed validation.
  - The worker no longer requests structured output while offering tools (D-020); LM Studio suppressed tool calls when `response_format` and `tools` were combined.
  - `run_verification` no longer requires a model-supplied snapshot (D-021); the registry captures it, so the model's call validates.
- **Files:** `src/bootstrap/env.ts`, `src/main.ts`, `src/adapters/models/openai-chat-completions.ts`, `src/application/agents/worker.ts`, `src/adapters/tools/tool-registry.ts`, `src/bootstrap/factory.ts`, `eslint.config.js`, `.prettierignore`, `.env.example`, `src/index.ts`, `test/bootstrap/env.test.ts`, `test/models/openai-chat-completions.test.ts`, `test/agents/agent-services.test.ts`, `test/config/load.test.ts`, `docs/runbook.md`, `docs/DECISIONS.md`, `factory.policy.json` (gitignored), and this board.
- **Decisions:** D-019 (provider capability profiles), D-020 (worker tools over structured output), D-021 (snapshot-free `run_verification`), plus `.env` loading.
- **Limitation:** the deterministic seeded-defect repair is covered by the fake-provider E2E test; the real runs all completed at revision 0.

### 2026-09-28 — FC-11 provider profiles (non-OpenAI frontier)

- **Status:** done. Added configurable OpenAI-compatible provider capability profiles so the frontier planner/reviewer can target DeepSeek, Anthropic's OpenAI-compat endpoint, or another endpoint without a second protocol. New `FRONTIER_PROVIDER` presets (`openai`, `deepseek`, `anthropic`, `custom`) plus `FRONTIER_BASE_URL`/`FRONTIER_API_KEY` and capability overrides; `OPENAI_*` retained as fallbacks. The adapter now emits strict `json_schema` or `json_object` structured output per capability, omits OpenAI-only fields when unsupported, and appends a JSON-only instruction in JSON-object mode.
- **Files:** `src/domain/models.ts`, `src/adapters/models/openai-chat-completions.ts`, `src/config/{schema,load}.ts`, `src/bootstrap/factory.ts`, `.env.example`, `docs/runbook.md`, `docs/DECISIONS.md`, `test/models/openai-chat-completions.test.ts`, `test/config/load.test.ts`, `test/acceptance/factory.test.ts`, and this board.
- **Decision:** D-019 keeps the D-008 single-protocol constraint while describing endpoint capabilities explicitly.
- **Follow-up:** BLK-01 still requires operator credentials for Gate 5; DeepSeek/Anthropic can now satisfy that configuration.

### 2026-09-28 — FC-11 → operator review

- **Status:** review. Added the production composition root (`src/bootstrap`), metered provider, task-scoped audited tool registry, bounded repository context/diff adapters, and the `pnpm start` service entry point. Fixed integration gaps: task deadline now aborts all workflow operations; completion revalidates the snapshot after review and fails closed on workspace mutation; verification must identify the captured snapshot and cover every configured command; diff capture fails on omitted tracked changes or truncation; tool calls and provider usage are persisted; runner shutdown aborts and awaits active work before the database closes.
- **Files:** `src/bootstrap/**`, `src/main.ts`, `src/adapters/models/metered-provider.ts`, `src/adapters/tools/repository-evidence.ts`, `src/application/tasks/audited-tools.ts`, `src/application/tasks/{ports,workflow,runner}.ts`, `src/adapters/tools/tool-registry.ts`, adapter/application/root barrels, `package.json`, `test/acceptance/factory.test.ts`, `test/tasks/workflow.test.ts`, `docs/runbook.md`, `docs/DECISIONS.md`, and this board.
- **Verification:** Node 24 `pnpm check` passed: 17 test files, 152 tests. Full-stack fake-provider acceptance covers clean completion with revision 0, a seeded defect repaired in revision 1, worktree isolation with an untouched source checkout, seeded-secret absence in persisted and provider-bound artifacts, ordered events, persisted tool calls and token usage, and graceful shutdown preserving queued work.
- **Decision:** D-018 records the composition/acceptance boundaries.
- **Blocker:** BLK-01 — Gate 5 real-provider milestone runs require operator-supplied provider/model/policy configuration, which is absent in this environment.

### 2026-09-28 — FC-10 → FC-11

- **Status:** done. Added HTTP-only `submit`, `status`, `events`, and `cancel` commands, shared-schema response validation, JSON output/errors, stable exit codes, and a compiled entry point. Requests use loopback HTTP, reject redirects, time out after 30 seconds, and are not retried.
- **Files:** `src/cli/client.ts`, `src/cli/run.ts`, `src/cli/main.ts`, `test/cli/run.test.ts`, `package.json`, `docs/cli.md`, `docs/DECISIONS.md`, and this board.
- **Verification:** Node 24 `pnpm check` passed: 16 test files, 148 tests (16 CLI tests), including CLI commands against a real loopback API listener. `pnpm cli --help` passed against the compiled entry point.
- **Decision:** D-017 defines command, output, exit-code, and request behavior.
- **Follow-up:** Optional wait/polling is deferred. FC-11 must compose the production service and runner and perform fake-provider and real-provider acceptance. The CLI requires an already-running API.

### 2026-09-28 — FC-09 → FC-10

- **Status:** done. Added Fastify task creation/read/events/cancellation endpoints, strict shared request/response schemas, stable error envelopes, 64 KiB body limit, and a loopback-only listen helper. Routes delegate to the real `TaskService`; tests inject in-memory persistence.
- **Files:** `src/adapters/api/**`, `src/contracts/http.ts`, `src/adapters/index.ts`, `test/api/server.test.ts`, `package.json`, `pnpm-lock.yaml`, `docs/http-api.md`, `docs/DECISIONS.md`, and this board.
- **Verification:** Node 24 `pnpm check` passed: 15 test files, 132 tests, including 15 API tests; formatter, ESLint, typecheck, and production build passed.
- **Decision:** D-016 defines the HTTP contract and transport lifecycle.
- **Follow-up:** FC-10 consumes the shared schemas. Production runtime/database/runner composition remains the integration follow-up recorded for FC-08; the API factory and listener are ready for that composition.

| Date       | Package | From                   | To            | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Verification                                                                                   |
| ---------- | ------- | ---------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 2026-09-27 | FC-08   | OpenCode (integration) | FC-09         | Added `TaskService` (validated creation, allowlisted-policy and budget snapshots, event reads, idempotent cancellation), deterministic `TaskWorkflow` (workspace prep, plan, execute/repair, independent verification of every policy command, post-verification snapshot-stability check, canonical reviewed diff hashing, and terminal mapping of cancellation to `cancelled`, budget exhaustion to `blocked`, and other errors to `failed`), single-concurrency `TaskRunner` with claim-time-fixed deadline and abort registry, `StartupReconciler`, and injected runtime/context/diff ports. Added D-015. Known limitations: production runtime factory and tool-call auditing deferred to integration; orchestration imports no concrete adapters. | `pnpm check` passed as part of 14 files/115 tests; 15 orchestration tests                      |
| 2026-09-27 | FC-07   | roles agent            | FC-08         | Added bounded planner, worker, and reviewer services; validated structured outputs; explicit untrusted repository-data delimiters; worker tool allowlist enforcement; timeout/cancellation handling; and public application exports. No decisions changed. Role services intentionally do not own persistence or workflow transitions.                                                                                                                                                                                                                                                                                                                                                                                                                  | `pnpm check` passed as part of 12 files/100 tests; 16 agent-role tests                         |
| 2026-09-27 | FC-05   | tools agent            | FC-08         | Added canonical path and symlink guards; bounded file/search/diff tools; fixed-command verification; sanitized subprocess environments; process-group timeout termination; complete Git diff metadata; and public adapter exports. Integration fixed denied-untracked handling so secret content is neither read nor hashed. No decisions changed. Known limitation: `search_files` requires an injected or host `rg` executable.                                                                                                                                                                                                                                                                                                                       | `pnpm check` passed as part of 12 files/100 tests; 14 tool/verification tests                  |
| 2026-09-26 | FC-06   | model agent            | FC-07         | Added normalized OpenAI and OpenAI-compatible Chat Completions adapters, structured output, tools, usage/refusal/error normalization, abort propagation, and deterministic fake provider. Real LM Studio request passed with Qwen3.5-4B.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `pnpm check` passed as part of 9 files/70 tests; real LM Studio structured-output probe passed |
| 2026-09-26 | FC-04   | workspace agent        | FC-05         | Added clean repository validation, immutable base-SHA capture, external worktree creation/removal, branch/path collision checks, cancellation, canonical-root enforcement, and deterministic complete snapshot hashing. Known limitation: snapshots currently read each untracked file into memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `pnpm check` passed as part of 9 files/70 tests; 12 workspace tests                            |
| 2026-09-26 | FC-03   | persistence agent      | FC-08         | Added initial SQLite migration, WAL/foreign-key/busy-timeout initialization, task/event/run repositories, per-task event sequencing, atomic lifecycle and cancellation operations, Zod-validated JSON persistence, and conflict/error mapping. Added D-014 during integration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `pnpm check` passed as part of 9 files/70 tests; 13 persistence tests                          |
| 2026-09-26 | FC-02   | OpenCode (integration) | Wave 1 agents | Added validated environment/provider/role configuration, operator-owned JSON repository policy, fixed verification argv, path and environment restrictions, task policy snapshots, dependency-injected loading, process loading, repository lookup, `.env.example`, and `factory.policy.example.json`. Added D-013 and extended the task contract to persist effective policy. Known limitation: filesystem existence and Git repository validity belong to FC-04.                                                                                                                                                                                                                                                                                      | `pnpm check` passed: 5 files, 28 tests                                                         |
| 2026-09-26 | FC-01   | OpenCode (integration) | Wave 1 agents | Added Zod domain schemas, exhaustive state transitions, typed errors, budgets, plans, review/result evidence, event/run records, normalized model protocol, and persistence/workspace/model/tool/verification/system ports under `src/domain`, `src/ports`, and `test/domain`. Added D-011 and D-012; clarified deterministic verification flow in D-005. Known limitation: adapters are intentionally not implemented.                                                                                                                                                                                                                                                                                                                                 | `pnpm check` passed: 4 files, 19 tests; dependency scans found no adapter imports              |
| 2026-09-26 | FC-00   | OpenCode (integration) | Unclaimed     | Added Git repository, Node/pnpm project, strict TypeScript, ESLint, Prettier, Vitest smoke test, build output, README, and lockfile. No architecture decisions changed. LM Studio API is currently stopped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `pnpm check` and frozen-lockfile install passed                                                |
