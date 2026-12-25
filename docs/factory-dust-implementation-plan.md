# Factory Dust v0.1 Implementation Plan

**Status:** Ready for contract freeze  
**Scope:** Factory Dust only  
**Target:** Node.js 24, TypeScript, pnpm, macOS on Apple Silicon

## 1. Outcome

Build a local, headless orchestration service that accepts one coding task, creates an isolated Git worktree, asks a frontier model for a plan, lets one local model work through controlled tools, runs authoritative verification, asks a frontier model to review the result, and repeats repairs within a fixed budget.

The milestone is complete when the same small TypeScript repository change succeeds repeatedly without manual file editing and leaves the source checkout untouched.

## 2. Scope

### Included

- strict TypeScript application and configuration
- loopback-only Fastify API
- SQLite persistence through Drizzle
- transactional task state and append-only event history
- one in-process task runner with concurrency one
- OpenAI and OpenAI-compatible model adapters
- planner, local worker, and reviewer roles
- bounded model/tool interaction loops
- Git repository validation and per-task worktrees
- controlled file, search, verification, and diff tools
- orchestrator-owned verification after every edit cycle
- reviewer feedback and bounded repair loop
- cancellation and timeout propagation
- thin CLI that calls the HTTP API
- fake-provider end-to-end tests
- one repeated real-provider acceptance scenario

### Excluded

- messaging and OpenClaw
- dashboard and SSE
- multiple workers or parallel task execution
- model routing based on task type
- frontier takeover after local failure
- distributed workers or remote inference management
- containers, VMs, or a claim of hostile-code sandboxing
- semantic/vector memory
- browser, deployment, GitHub, commit, push, or merge tools
- automatic dependency installation in target repositories

## 3. v0.1 Safety Posture

Factory Dust v0.1 is a **trusted-repository local prototype**, not a sandbox. It may execute operator-configured verification commands from code that a model has edited. Git worktrees isolate changes from the source checkout but do not isolate processes, credentials, the network, or the host filesystem.

Required safeguards still apply:

- bind only to `127.0.0.1`
- accept only repositories explicitly listed in operator configuration
- reject symlinks in model-accessible paths
- deny `.git`, environment files, secrets directories, and factory policy files
- strip the subprocess environment to an explicit allowlist
- bound file sizes, output sizes, tool calls, model turns, duration, and revisions
- execute only operator-owned command definitions
- never treat repository-owned configuration as authorization

Running Factory Dust against untrusted repositories requires a future container or VM boundary.

## 4. Contract Freeze

No adapter implementation starts until Gate 0 freezes the following Zod schemas and TypeScript ports.

### Domain contracts

- `Task`, `TaskStatus`, and terminal outcome
- `TaskPlan` and `TaskStep`
- `ReviewResult` and issue severity
- `TaskResult` and verification evidence
- typed task and operation errors
- task-level budgets

### State transitions

| From                       | To          | Cause                                          |
| -------------------------- | ----------- | ---------------------------------------------- |
| `queued`                   | `preparing` | runner claims task                             |
| `preparing`                | `planning`  | worktree ready                                 |
| `planning`                 | `executing` | valid plan persisted                           |
| `executing`                | `verifying` | worker turn ends                               |
| `verifying`                | `reviewing` | required checks pass                           |
| `verifying`                | `revising`  | checks fail and budget remains                 |
| `reviewing`                | `completed` | deterministic gates pass and reviewer approves |
| `reviewing`                | `revising`  | reviewer rejects and budget remains            |
| `revising`                 | `verifying` | repair turn ends                               |
| any nonterminal            | `cancelled` | cancellation is observed                       |
| any nonterminal            | `failed`    | non-recoverable system failure                 |
| `verifying` or `reviewing` | `blocked`   | revision budget exhausted                      |

Invalid transitions must fail before state is written. Every successful transition and its event are committed in one database transaction.

### Attempt semantics

`maxRevisions` means repairs after the initial execution, not total worker calls.

```text
initial execution
  -> verification
  -> repair when verification fails, otherwise review
  -> repair 1
  -> verification
  -> repair when verification fails, otherwise review
  -> ...
  -> repair N
  -> verification
  -> review when verification passes
  -> completed or blocked
```

Every edited snapshot is verified. Every verification-passing snapshot is reviewed, and no task completes without review of the verified final snapshot. Deterministic failure can block without spending a reviewer call.

### Ports

Freeze interfaces for:

- `TaskRepository`
- `EventRepository`
- `RunRepository`
- `WorkspaceManager`
- `ModelProvider`
- `ToolRegistry`
- `VerificationRunner`
- `Clock` and `IdGenerator`

Ports live in domain/application modules. Adapters implement them without leaking SDK or ORM types back into core logic.

## 5. Target Structure

```text
src/
  domain/           schemas, entities, transitions, errors, events
  application/      use cases and orchestration loop
  ports/            interfaces owned by the application
  adapters/
    api/            Fastify routes and HTTP schemas
    models/         OpenAI and OpenAI-compatible providers
    persistence/    Drizzle repositories and migrations
    tools/          file, search, verification, and diff tools
    workspace/      repository validation and Git worktrees
  config/           validated operator-owned configuration
  cli/              HTTP client and terminal rendering
  index.ts          composition root only
test/
  contract/         adapter contract suites
  integration/      SQLite, Git, API, and fake-model workflows
  fixtures/         repositories and provider responses
```

Dependency direction:

```text
adapters -> application -> domain
adapters -> ports <- application
ports -> domain
```

The domain imports no framework, ORM, model SDK, process, or filesystem implementation.

## 6. Work Packages

Package IDs are stable tracking identifiers. Agents claim them in `docs/PROGRESS.md`.

### FC-00: Repository Skeleton and Quality Gates

**Owner scope:** project setup and shared files  
**Depends on:** none  
**Delivers:** package scripts, strict TypeScript, lint/format policy, Vitest, directory skeleton, CI-equivalent `check` command  
**Acceptance:** clean install followed by build, typecheck, and tests succeeds

### FC-01: Domain and Protocol Contracts

**Owner scope:** `src/domain`, `src/ports`, domain tests  
**Depends on:** FC-00  
**Delivers:** schemas, state transition table, events, typed errors, budgets, all shared ports  
**Acceptance:** transition and schema tests cover all valid/invalid cases; no adapter imports

### FC-02: Configuration and Policy

**Owner scope:** `src/config`, config tests  
**Depends on:** FC-01  
**Delivers:** validated environment/file config, repository allowlist, role/model mapping, command policy, limits, loopback enforcement  
**Acceptance:** unsafe and incomplete configurations fail at startup with actionable errors

### FC-03: Persistence and Event Store

**Owner scope:** `src/adapters/persistence`, migrations, persistence tests  
**Depends on:** FC-01  
**Delivers:** Drizzle schema and repositories for tasks, events, agent runs, tool calls, verification runs  
**Acceptance:** transition plus event append is atomic; events have deterministic per-task sequence; migrations work from an empty database

### FC-04: Workspace Manager

**Owner scope:** `src/adapters/workspace`, Git fixture tests  
**Depends on:** FC-01  
**Delivers:** repository validation, base SHA capture, branch/worktree creation, lifecycle metadata, cleanup policy  
**Acceptance:** source checkout remains unchanged; branch collisions and invalid/dirty repositories produce typed errors

### FC-05: Tool Runtime and Path Policy

**Owner scope:** `src/adapters/tools`, tool contract tests  
**Depends on:** FC-01, FC-04  
**Delivers:** registry and tools for `read_file`, `write_file`, `search_files`, `run_verification`, and `git_diff`  
**Acceptance:** permission checks precede execution; traversal, absolute paths, symlinks, denied files, oversized I/O, arbitrary commands, and timeout escapes are rejected

`git_diff` must report the complete change against the captured base SHA, including staged, unstaged, deleted, renamed, and untracked files. Truncation must be explicit and preserve hashes/metadata.

### FC-06: Model Gateway

**Owner scope:** `src/adapters/models`, provider fixtures and contract tests  
**Depends on:** FC-01  
**Delivers:** normalized provider request/result/error types, OpenAI adapter, OpenAI-compatible adapter, fake provider  
**Acceptance:** adapters pass one contract suite for structured output, tool calls, usage, refusal, malformed output, timeout, cancellation, and truncation

Use one v0.1 protocol path across providers. The contract freeze must select Chat Completions or Responses API based on verified LM Studio compatibility; adapters must not silently mix semantics.

### FC-07: Agent Roles

**Owner scope:** `src/application/agents`, prompt fixtures, role tests  
**Depends on:** FC-01, FC-06  
**Delivers:** planner, worker, and reviewer services with bounded turns and explicit context assembly  
**Acceptance:** planner and reviewer outputs validate; worker cannot invoke ungranted tools; repository text is clearly delimited as untrusted data

### FC-08: Orchestration and Runner

**Owner scope:** `src/application/tasks`, workflow tests  
**Depends on:** FC-03, FC-04, FC-05, FC-07  
**Delivers:** task creation, single-concurrency runner, workflow, independent verification, revisions, budgets, cancellation, startup reconciliation  
**Acceptance:** fake-provider tests cover success, repair, verification failure, reviewer rejection, malformed model output, cancellation, timeout, and budget exhaustion

On startup, interrupted tasks are marked `blocked` with a recovery event in v0.1; automatic resume is deferred.

### FC-09: HTTP API

**Owner scope:** `src/adapters/api`, API tests  
**Depends on:** FC-01, FC-02, FC-03, FC-08  
**Delivers:** create/get/list-events/cancel endpoints, typed errors, body limits  
**Acceptance:** API schemas are shared with the CLI; service binds to loopback; unknown IDs and invalid requests have stable responses

Initial endpoints:

```http
POST /tasks
GET  /tasks/:id
GET  /tasks/:id/events
POST /tasks/:id/cancel
```

### FC-10: CLI

**Owner scope:** `src/cli`, CLI tests  
**Depends on:** FC-09  
**Delivers:** submit, status, events, cancel, and optional wait commands  
**Acceptance:** CLI is only an API client and contains no orchestration logic

### FC-11: End-to-End Acceptance

**Owner scope:** integration fixtures, acceptance scripts, docs  
**Depends on:** FC-00 through FC-10  
**Delivers:** fake-provider E2E suite, real OpenAI/LM Studio smoke test, operator runbook  
**Acceptance:** the milestone task succeeds repeatedly, one seeded defect is repaired, seeded secrets do not appear in persisted or cloud-bound artifacts, and worktrees are inspectable after completion

## 7. Parallel Execution Plan

### Wave 0: One integration agent

- FC-00
- FC-01 contract freeze
- record unresolved decisions in `docs/DECISIONS.md`

No feature branches should invent shared types during this wave.

### Wave 1: Parallel adapter foundations

- Agent A: FC-02 configuration
- Agent B: FC-03 persistence
- Agent C: FC-04 workspace manager
- Agent D: FC-06 model gateway

All agents implement the frozen FC-01 ports and run shared contract tests. FC-04 and FC-06 use injected policy/config fixtures until FC-02 is integrated.

### Wave 2: Security and application services

- Agent A: FC-05 tool runtime
- Agent B: FC-07 agent roles using fake tools/providers
- Agent C: persistence/workspace integration and adversarial tests

FC-05 starts when FC-04 is stable. FC-07 uses a fake tool registry until FC-05 is integrated.

### Wave 3: Workflow and interfaces

- Agent A: FC-08 orchestration
- Agent B: FC-09 HTTP API against an application-service fake
- Agent C: expand deterministic E2E scenarios

Integrate FC-09 with the real orchestrator only after FC-08 passes its fake-adapter suite.

### Wave 4: Operator path and acceptance

- Agent A: FC-10 CLI
- Agent B: FC-11 real-provider acceptance and runbook
- Integration owner: final composition, dependency audit, migration verification

## 8. Integration Gates

### Gate 0: Contracts Frozen

- all FC-01 schemas and ports reviewed
- SQLite driver selected
- common model protocol selected
- command/config trust model recorded
- state, revision, cancellation, and budget semantics recorded

### Gate 1: Adapters Conform

- persistence, workspace, tools, and model adapters pass contract suites
- no adapter-specific type leaks into application or domain code

### Gate 2: Security Boundary Tested

- adversarial path tests pass
- worktree isolation tests pass
- subprocess timeout, output bound, environment allowlist, and descendant termination pass
- trusted-repository limitation is documented in API/runbook

### Gate 3: Deterministic Workflow Passes

- fake-provider happy path passes
- one repair cycle passes
- all failure, cancellation, and exhaustion paths end in a valid terminal state
- every state transition has a matching ordered event

### Gate 4: Interfaces Pass

- API contract tests pass
- CLI exercises API without direct storage access
- empty-database migration and startup reconciliation pass

### Gate 5: Milestone Repeats

- run the real milestone at least five times
- record completion rate, duration, revisions, model calls, and failures
- target at least four successful runs out of five before calling v0.1 complete

## 9. Definition of Done

Factory Dust v0.1 is done when:

- `pnpm check` passes from a clean checkout
- migrations initialize a new database
- API and CLI can create and inspect tasks
- each task records base SHA, isolated worktree, runs, tool calls, verification, review, and ordered events
- invalid model output cannot mutate lifecycle state
- tools cannot escape the configured workspace through lexical paths or symlinks
- only configured verification commands can run
- final completion requires verification for the reviewed snapshot and reviewer approval
- revision, time, output, model-turn, and tool-call budgets are enforced
- cancellation reaches model calls and subprocesses
- the repeated milestone meets Gate 5
- limitations and recovery procedures are documented

## 10. Deferred Follow-Up

After v0.1, prioritize crash resume, actual process sandboxing, task concurrency, richer cost accounting, SSE, and only then messaging or a dashboard.
