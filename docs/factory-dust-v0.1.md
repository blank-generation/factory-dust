# Factory Dust v0.1

## Local-first agent orchestration with frontier-model supervision

**Target machine:** MacBook Pro, Apple M4 Pro, 24 GB unified memory  
**Primary use case:** Local agents perform most routine work; frontier models plan, review, verify, and handle escalation.

---

## 1. Goal

Factory Dust is a small, headless orchestration service for running agentic tasks across local and cloud models.

The first version should:

1. Accept a task.
2. Ask a supervisor/planner model to convert it into a structured plan.
3. Assign the work to a local model.
4. Allow the local model to use a controlled set of tools.
5. Run tests or validation.
6. Send the result to a frontier model for review.
7. Return concrete feedback to the local worker if changes are required.
8. Repeat within a fixed iteration budget.
9. Persist task state, model runs, tool calls, and results.

The core principle is:

> **Factory Dust owns state, workflow, permissions, and verification. Models only propose actions.**

This keeps the system understandable and replaceable even as models and runtimes change.

---

## 2. Non-goals for v0.1

Do **not** build these yet:

- Telegram / WhatsApp / Signal integration
- OpenClaw integration
- Web dashboard
- Long-term semantic memory
- Vector database
- Distributed workers
- Kubernetes
- Complex multi-agent hierarchies
- Autonomous unrestricted shell access
- Agent-to-agent social simulations
- Multiple simultaneous coding teams

The first version should work reliably from an HTTP API and CLI.

---

## 3. High-level architecture

```text
                     ┌──────────────────────┐
                     │     Client / CLI     │
                     │ POST /tasks          │
                     └──────────┬───────────┘
                                │
                                ▼
                    ┌──────────────────────┐
                    │    Factory Dust      │
                    │                      │
                    │ Task State Machine   │
                    │ Event Log            │
                    │ Tool Permissions     │
                    │ Retry / Budget Logic │
                    └───────┬──────────────┘
                            │
             ┌──────────────┴──────────────┐
             │                             │
             ▼                             ▼
    ┌──────────────────┐          ┌──────────────────┐
    │  Local Worker    │          │ Frontier Model   │
    │  Qwen3.5-4B      │          │ OpenAI           │
    │  via LM Studio   │          │ Planner/Reviewer │
    └────────┬─────────┘          └────────┬─────────┘
             │                             │
             └──────────────┬──────────────┘
                            │
                            ▼
                    ┌──────────────────┐
                    │   Tool Runtime   │
                    │                  │
                    │ read_file        │
                    │ write_file       │
                    │ search_files     │
                    │ run_tests        │
                    │ git_diff         │
                    └────────┬─────────┘
                             │
                             ▼
                    ┌──────────────────┐
                    │   Workspace      │
                    │ Git worktree     │
                    └──────────────────┘
```

Later, messaging systems such as OpenClaw should call Factory Dust through the same API rather than becoming part of its internals.

---

# 4. Recommended technology stack

## Runtime

### Node.js 24 LTS

**Recommendation:** Node.js 24 LTS + TypeScript.

Why:

- Mature ecosystem.
- Excellent HTTP/tooling libraries.
- Native async model fits agent workflows well.
- Easy integration with OpenAI-compatible APIs.
- You already work heavily in TypeScript/Node.
- Plenty fast enough because inference, Git, tests, and filesystem operations dominate runtime cost.

Do not optimize the orchestration service before it has something meaningful to orchestrate.

---

## Language

### TypeScript

Use strict TypeScript.

```json
{
  "compilerOptions": {
    "strict": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext"
  }
}
```

The agent boundary is inherently untrusted. Strong types plus runtime schemas help stop model output from quietly becoming program state.

---

## Package manager

### pnpm

Recommended for:

- deterministic installs
- fast workspace support
- future monorepo expansion

A future repository could become:

```text
factory/
├── apps/
│   ├── core/
│   ├── cli/
│   └── dashboard/
└── packages/
    ├── protocol/
    ├── model-gateway/
    └── tool-sdk/
```

Do **not** start with that structure unless needed. One package is enough for v0.1.

---

## HTTP server

### Fastify

Recommended over Express for Factory Dust.

Reasons:

- lightweight
- good TypeScript support
- schema-oriented request handling
- mature plugin system
- integrates well with structured logging

Initial endpoints:

```http
POST /tasks
GET  /tasks/:id
GET  /tasks/:id/events
POST /tasks/:id/cancel
```

A WebSocket/SSE event stream can be added later.

---

## Runtime validation

### Zod 4

Use Zod for every boundary controlled by a model or outside client.

Validate:

- incoming API requests
- planner output
- worker tool calls
- reviewer output
- configuration
- persisted JSON blobs

Example:

```ts
import { z } from "zod";

export const ReviewResultSchema = z.object({
  approved: z.boolean(),

  issues: z.array(
    z.object({
      severity: z.enum(["minor", "major", "critical"]),
      description: z.string(),
      suggestedFix: z.string().optional(),
    }),
  ),

  summary: z.string(),
});

export type ReviewResult = z.infer<typeof ReviewResultSchema>;
```

Never trust JSON merely because an LLM promised it was JSON.

---

# 5. Local inference

## Recommended v0.1 runtime: LM Studio

For the first phase, use LM Studio as the local inference server.

Factory Dust should **not depend on LM Studio-specific APIs**.

Talk to it through its OpenAI-compatible API:

```text
http://127.0.0.1:1234/v1
```

LM Studio currently supports OpenAI-compatible:

- `/v1/responses`
- `/v1/chat/completions`
- `/v1/embeddings`
- tool calling

This means the same basic client abstraction can communicate with both local models and OpenAI.

Example:

```ts
import OpenAI from "openai";

const local = new OpenAI({
  apiKey: "local",
  baseURL: "http://127.0.0.1:1234/v1",
});

const cloud = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});
```

Factory Dust should see logical model roles rather than providers:

```text
worker
planner
reviewer
```

Configuration decides where they run.

---

## Initial local model

### Qwen3.5-4B

Use it as the first local worker.

Suitable initial responsibilities:

- repository exploration
- small code changes
- refactoring
- test generation
- documentation
- structured extraction
- repetitive implementation work
- applying reviewer feedback

Do not expect a 4B model to reliably own broad architectural decisions without supervision.

The harness should compensate for model size through:

- narrow task scope
- structured plans
- bounded context
- explicit acceptance criteria
- tool restrictions
- automated tests
- frontier-model review

---

## Future local runtimes

Factory Dust should be able to replace LM Studio later with:

- MLX / MLX-LM
- llama.cpp server
- Ollama
- vLLM on a Linux GPU machine
- another OpenAI-compatible inference server

This is why the model-provider interface matters.

---

# 6. Frontier model responsibilities

The frontier model should initially perform three jobs.

## Planner

Turns:

```text
"Add pagination to the users endpoint."
```

into:

```json
{
  "summary": "Implement cursor-based pagination",
  "steps": [
    {
      "id": "inspect",
      "description": "Inspect the existing users route and repository layer"
    },
    {
      "id": "implement",
      "description": "Add pagination parameters and database query logic"
    },
    {
      "id": "test",
      "description": "Add pagination tests"
    }
  ],
  "acceptanceCriteria": [
    "Existing behaviour remains compatible",
    "Page size is bounded",
    "Tests pass"
  ]
}
```

## Reviewer

Reviews:

- git diff
- test results
- worker summary
- original objective
- acceptance criteria

It should return structured output rather than prose.

## Escalation agent

Later, if the local model repeatedly fails, the frontier model can take over the task directly.

For v0.1, simply mark the task as `blocked` after its retry budget is exhausted.

---

# 7. Model abstraction

Models are not agents.

Create a simple provider contract.

```ts
export interface ModelRequest {
  model: string;
  system?: string;
  input: unknown;
  tools?: ToolDefinition[];
}

export interface ModelResponse {
  text?: string;
  toolCalls?: ToolCall[];
  raw?: unknown;
}

export interface ModelProvider {
  generate(request: ModelRequest): Promise<ModelResponse>;
}
```

Implement:

```text
OpenAIProvider
OpenAICompatibleProvider
```

The second handles LM Studio and future compatible servers.

Avoid coupling business logic to model SDK internals.

---

# 8. Agent roles

Start with exactly three roles.

```text
Planner
Worker
Reviewer
```

## Planner

Typically frontier-hosted.

Allowed tools:

```text
read_file
search_files
```

Purpose:

- understand task
- create execution plan
- define acceptance criteria

---

## Worker

Initially Qwen3.5-4B locally.

Allowed tools:

```text
read_file
write_file
search_files
run_tests
git_diff
```

Purpose:

- execute plan
- edit workspace
- test work
- respond to reviewer feedback

---

## Reviewer

Frontier-hosted.

Allowed tools:

```text
read_file
search_files
git_diff
```

Purpose:

- inspect work
- verify acceptance criteria
- identify issues
- approve or reject

It should generally not modify files.

---

# 9. Task state machine

Use explicit application state.

```text
QUEUED
   │
   ▼
PLANNING
   │
   ▼
EXECUTING
   │
   ▼
REVIEWING
   │
   ├──────── PASS ────────► COMPLETED
   │
   └──────── FAIL
              │
              ▼
          REVISING
              │
              └────────────► EXECUTING

Retry limit exceeded
              │
              ▼
           BLOCKED
```

Recommended task statuses:

```ts
export type TaskStatus =
  | "queued"
  | "planning"
  | "executing"
  | "reviewing"
  | "revising"
  | "completed"
  | "blocked"
  | "failed"
  | "cancelled";
```

Do not let the LLM decide the current state.

---

# 10. Core task model

```ts
export interface FactoryTask {
  id: string;

  objective: string;
  workspace: string;

  status: TaskStatus;

  plan?: TaskPlan;

  iteration: number;
  maxIterations: number;

  createdAt: Date;
  updatedAt: Date;
}
```

Plan:

```ts
export interface TaskPlan {
  summary: string;

  steps: TaskStep[];

  acceptanceCriteria: string[];
}

export interface TaskStep {
  id: string;

  description: string;

  status: "pending" | "running" | "completed" | "failed";

  allowedTools: string[];
}
```

---

# 11. Factory execution loop

The first implementation can remain intentionally simple.

```ts
async function runTask(task: FactoryTask) {
  task.status = "planning";

  task.plan = await planner.createPlan(task);

  while (task.iteration < task.maxIterations) {
    task.status = "executing";

    const result = await worker.execute({
      task,
      plan: task.plan,
    });

    task.status = "reviewing";

    const review = await reviewer.review({
      task,
      plan: task.plan,
      result,
    });

    if (review.approved) {
      task.status = "completed";

      return {
        task,
        result,
        review,
      };
    }

    task.status = "revising";

    await worker.revise({
      task,
      feedback: review,
    });

    task.iteration++;
  }

  task.status = "blocked";

  throw new Error("Task exceeded maximum revision count");
}
```

Later this becomes a more sophisticated workflow engine.

Do not begin with one.

---

# 12. Structured reviewer output

Define a schema such as:

```ts
const ReviewResultSchema = z.object({
  approved: z.boolean(),

  issues: z.array(
    z.object({
      severity: z.enum(["minor", "major", "critical"]),

      description: z.string(),

      suggestedFix: z.string().optional(),
    }),
  ),

  summary: z.string(),
});
```

Example:

```json
{
  "approved": false,
  "issues": [
    {
      "severity": "major",
      "description": "Pagination does not enforce a maximum page size.",
      "suggestedFix": "Clamp limit to 100."
    }
  ],
  "summary": "Implementation is functional but requires input bounding."
}
```

Factory Dust decides what happens next.

---

# 13. Tool system

The tool runtime is the primary security boundary.

Models should request tools rather than receiving unrestricted machine access.

```ts
export interface ToolContext {
  taskId: string;
  workspaceRoot: string;
}

export interface Tool<TInput, TOutput> {
  name: string;

  execute(input: TInput, context: ToolContext): Promise<TOutput>;
}
```

Register them centrally:

```ts
registry.register(readFileTool);
registry.register(writeFileTool);
registry.register(searchFilesTool);
registry.register(runTestsTool);
registry.register(gitDiffTool);
```

---

## Initial tools

### `read_file`

Input:

```json
{
  "path": "src/auth.ts"
}
```

Security rules:

- resolve path against workspace root
- reject traversal outside workspace
- enforce maximum file size

---

### `write_file`

Input:

```json
{
  "path": "src/auth.ts",
  "content": "..."
}
```

Security rules:

- workspace only
- configurable extension allowlist
- create backups through Git rather than manual copies

---

### `search_files`

Prefer a deterministic implementation using tools such as `rg`.

Example:

```text
rg "getUser" src/
```

---

### `run_tests`

Do not initially provide arbitrary command execution.

Instead expose a constrained operation:

```json
{
  "tool": "run_tests",
  "arguments": {
    "command": "pnpm test"
  }
}
```

The allowed commands should come from project configuration rather than arbitrary model-generated shell.

Later:

```yaml
commands:
  test: pnpm test
  lint: pnpm lint
  typecheck: pnpm typecheck
```

The model requests:

```text
run_tests:test
```

not:

```text
shell:"whatever seemed spiritually appropriate"
```

---

### `git_diff`

Return:

```text
git diff
git status
```

Potentially truncate large output.

---

# 14. Process execution

### Recommended package: `execa`

Use Execa for controlled subprocess execution.

Reasons:

- Promise-based
- output capture
- timeouts
- cancellation
- clean argument handling

Avoid building commands through concatenated shell strings wherever possible.

Prefer:

```ts
execa("git", ["diff"], {
  cwd: workspace,
});
```

over:

```ts
exec(`git diff ${somethingFromAnLLM}`);
```

The latter is how a software factory turns into a surprisingly efficient chaos factory.

---

# 15. Workspace isolation

## v0.1: Git worktrees

Each coding task should execute in its own worktree.

Example:

```text
project/
  main checkout

.factory/
  worktrees/
    task-01/
    task-02/
```

Create:

```bash
git worktree add \
  .factory/worktrees/task-01 \
  -b factory/task-01
```

Advantages:

- tasks cannot overwrite each other's files
- easy review
- easy rollback
- clean diff
- easy branch creation
- minimal overhead

Later:

```text
worktree
   ↓
container
   ↓
sandbox / ephemeral VM
```

Containers are not necessary for the first local prototype.

---

# 16. Persistence

## SQLite

Use SQLite for v0.1.

There is no useful reason to deploy Postgres for a single-machine prototype.

### Recommended ORM

**Drizzle ORM**

Use either:

```text
better-sqlite3
```

or Node's SQLite support depending on the exact integration you prefer.

Drizzle supports SQLite directly and keeps schemas strongly typed.

---

## Initial tables

### `tasks`

```sql
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,

  objective TEXT NOT NULL,
  workspace TEXT NOT NULL,

  status TEXT NOT NULL,

  plan_json TEXT,

  iteration INTEGER NOT NULL DEFAULT 0,
  max_iterations INTEGER NOT NULL DEFAULT 3,

  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

### `task_events`

```sql
CREATE TABLE task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,

  type TEXT NOT NULL,
  payload_json TEXT,

  created_at TEXT NOT NULL,

  FOREIGN KEY(task_id)
    REFERENCES tasks(id)
);
```

### `agent_runs`

```sql
CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,

  role TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,

  input_json TEXT,
  output_json TEXT,

  input_tokens INTEGER,
  output_tokens INTEGER,

  started_at TEXT,
  completed_at TEXT,

  FOREIGN KEY(task_id)
    REFERENCES tasks(id)
);
```

### `tool_calls`

Worth adding early:

```sql
CREATE TABLE tool_calls (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  agent_run_id TEXT,

  tool TEXT NOT NULL,

  input_json TEXT,
  output_json TEXT,

  success INTEGER NOT NULL,

  started_at TEXT,
  completed_at TEXT
);
```

This gives you an audit trail from day one.

---

# 17. Event system

Every meaningful action should produce an event.

Examples:

```text
task.created
task.started
plan.created

agent.started
agent.completed

tool.requested
tool.completed
tool.failed

review.started
review.completed

task.revision_requested
task.completed
task.failed
task.blocked
```

Example:

```ts
interface FactoryEvent {
  id: string;
  taskId: string;

  type: string;

  timestamp: Date;

  payload?: unknown;
}
```

Initially:

```text
emit event
    ↓
save to SQLite
```

Later:

```text
                    ┌─ CLI
                    │
Factory Events ─────┼─ Dashboard
                    │
                    ├─ OpenClaw
                    │
                    └─ Notifications
```

This prevents messaging/UI concerns from leaking into Factory Dust.

---

# 18. Logging

### Pino

Use structured JSON logging.

Fastify uses Pino naturally, and machine-readable logs will matter once multiple agent runs happen simultaneously.

Example context:

```json
{
  "taskId": "task_123",
  "agentRunId": "run_234",
  "agent": "worker",
  "model": "qwen-local",
  "event": "tool.completed"
}
```

Human-readable logs can use `pino-pretty` during development.

---

# 19. Testing

### Vitest 5

Use Vitest for:

- state machine tests
- tool validation
- path-security tests
- model-output parser tests
- API tests
- fake-provider integration tests

The most important tests are probably **not** model tests.

They are tests proving that badly behaved model output cannot:

- escape its workspace
- bypass state transitions
- call unauthorized tools
- execute arbitrary commands
- create infinite revision loops

---

# 20. Repository structure

```text
factory-dust/
├── src/
│   ├── index.ts
│   │
│   ├── config/
│   │   └── config.ts
│   │
│   ├── core/
│   │   ├── factory.ts
│   │   ├── task.ts
│   │   ├── plan.ts
│   │   ├── state-machine.ts
│   │   └── events.ts
│   │
│   ├── agents/
│   │   ├── agent.ts
│   │   ├── planner.ts
│   │   ├── worker.ts
│   │   └── reviewer.ts
│   │
│   ├── models/
│   │   ├── provider.ts
│   │   ├── openai.ts
│   │   └── openai-compatible.ts
│   │
│   ├── tools/
│   │   ├── tool.ts
│   │   ├── registry.ts
│   │   ├── read-file.ts
│   │   ├── write-file.ts
│   │   ├── search-files.ts
│   │   ├── run-tests.ts
│   │   └── git-diff.ts
│   │
│   ├── workspace/
│   │   ├── workspace.ts
│   │   └── git-worktree.ts
│   │
│   ├── storage/
│   │   ├── database.ts
│   │   ├── schema.ts
│   │   ├── tasks.ts
│   │   └── events.ts
│   │
│   └── api/
│       ├── server.ts
│       └── routes/
│           └── tasks.ts
│
├── test/
│
├── data/
│   └── factory.db
│
├── .factory/
│   └── worktrees/
│
├── drizzle/
│
├── package.json
├── tsconfig.json
├── drizzle.config.ts
└── .env
```

---

# 21. Configuration

Example:

```env
FACTORY_PORT=4040

DATABASE_URL=./data/factory.db

LOCAL_MODEL_BASE_URL=http://127.0.0.1:1234/v1
LOCAL_MODEL_API_KEY=local
LOCAL_WORKER_MODEL=qwen3.5-4b

OPENAI_API_KEY=...

PLANNER_MODEL=<frontier-model>
REVIEWER_MODEL=<frontier-model>

MAX_TASK_ITERATIONS=3
```

Later, move role mapping into YAML/TOML:

```yaml
models:
  worker:
    provider: local
    model: qwen3.5-4b

  planner:
    provider: openai
    model: frontier

  reviewer:
    provider: openai
    model: frontier
```

Factory logic should use:

```text
worker
planner
reviewer
```

rather than hard-coded model names.

---

# 22. Initial API

## Create task

```http
POST /tasks
Content-Type: application/json
```

```json
{
  "objective": "Add pagination to the users endpoint.",
  "repository": "/Users/me/dev/example-api"
}
```

Response:

```json
{
  "id": "task_01J...",
  "status": "queued"
}
```

---

## Get task

```http
GET /tasks/task_01J...
```

Example:

```json
{
  "id": "task_01J...",
  "objective": "Add pagination to the users endpoint.",
  "status": "reviewing",
  "iteration": 1
}
```

---

## Event history

```http
GET /tasks/task_01J.../events
```

Later add:

```http
GET /tasks/task_01J.../stream
```

using Server-Sent Events.

That event stream can eventually power dashboards and messaging gateways.

---

# 23. Recommended dependencies

Core:

```bash
pnpm add \
  fastify \
  zod \
  openai \
  drizzle-orm \
  better-sqlite3 \
  execa \
  pino
```

Development:

```bash
pnpm add -D \
  typescript \
  tsx \
  vitest \
  drizzle-kit \
  @types/node \
  @types/better-sqlite3 \
  pino-pretty
```

Potentially useful later:

```text
@fastify/swagger       API documentation
@fastify/cors          dashboard/API clients
nanoid                 readable IDs
yaml                   configuration
eventemitter3          if the event layer becomes more complex
```

Do not add a queue framework yet.

---

# 24. Development commands

Example:

```json
{
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "start": "node dist/index.js",
    "build": "tsc -p tsconfig.json",

    "test": "vitest",
    "test:run": "vitest run",

    "db:generate": "drizzle-kit generate",
    "db:migrate": "drizzle-kit migrate"
  }
}
```

---

# 25. Phase plan

## Phase 0 — Skeleton

Build:

- TypeScript project
- Fastify server
- config
- SQLite
- migrations
- basic task CRUD
- event storage

Success condition:

```text
POST /tasks
```

creates a persisted task.

---

## Phase 1 — Model gateway

Implement:

```text
ModelProvider
OpenAIProvider
OpenAICompatibleProvider
```

Connect:

```text
OpenAI
LM Studio
```

Success condition:

Factory Dust can send the same abstract request to either provider.

---

## Phase 2 — Planner

Frontier model produces a validated `TaskPlan`.

Success condition:

```text
task
 ↓
planner
 ↓
validated structured plan
 ↓
SQLite
```

---

## Phase 3 — Tool runtime

Implement:

```text
read_file
write_file
search_files
run_tests
git_diff
```

Success condition:

A fake worker can invoke tools safely without leaving the workspace.

---

## Phase 4 — Local worker

Connect Qwen3.5-4B.

Success condition:

A small coding task can be completed entirely by the local worker.

---

## Phase 5 — Reviewer loop

Add:

```text
worker
 ↓
reviewer
 ↓
PASS

or

feedback
 ↓
worker
```

Set:

```text
maxIterations = 3
```

Success condition:

The system successfully corrects at least one deliberately introduced defect.

---

## Phase 6 — Git worktrees

Each task gets:

```text
factory/<task-id>
```

branch + isolated worktree.

Success condition:

Two tasks can operate against the same repository without touching the same working directory.

---

## Phase 7 — CLI

Example:

```bash
factory run \
  ~/dev/example-api \
  "Add pagination to the users endpoint"
```

Output:

```text
Planning...
Worker: Qwen local

Step 1/3 complete
Step 2/3 complete

Tests: PASS

Reviewing with frontier model...

Reviewer requested 1 change.

Revision 1/3...

Tests: PASS
Review: PASS

Task completed.
```

---

# 26. Later expansion

Once Factory Dust works, build outward.

```text
                       ┌─────────────┐
                       │  Telegram   │
                       ├─────────────┤
                       │  WhatsApp   │
                       ├─────────────┤
                       │  OpenClaw   │
                       ├─────────────┤
                       │    Web UI   │
                       └──────┬──────┘
                              │
                              ▼
                       Factory Dust
                              │
                   ┌──────────┴──────────┐
                   ▼                     ▼
             Local Workers         Frontier Models
```

Later Factory Dust can support:

```text
worker-small
worker-code
worker-research
planner
reviewer
architect
vision
```

The roles remain logical abstractions.

---

# 27. Future dedicated machine

Your M4 Pro is the first worker host.

Later:

```text
MacBook
   │
   │ Factory API
   ▼
Controller
   │
   ├──────── OpenAI
   │
   └──────── Dedicated Linux GPU box
                 │
                 ├── worker-1
                 ├── worker-2
                 ├── larger Qwen model
                 └── embeddings
```

At that point the orchestration layer should require almost no architectural change.

Only the model configuration changes.

---

# 28. Technology summary

| Responsibility      | Recommended v0.1              |
| ------------------- | ----------------------------- |
| Language            | TypeScript                    |
| Runtime             | Node.js 24 LTS                |
| Package manager     | pnpm                          |
| HTTP                | Fastify                       |
| Validation          | Zod 4                         |
| Persistence         | SQLite                        |
| ORM                 | Drizzle ORM                   |
| Local inference     | LM Studio                     |
| Local worker        | Qwen3.5-4B                    |
| Frontier models     | OpenAI                        |
| Model API           | OpenAI-compatible abstraction |
| Process execution   | Execa                         |
| Workspace isolation | Git worktrees                 |
| Logging             | Pino                          |
| Tests               | Vitest 5                      |
| API style           | REST + later SSE              |
| Queue               | In-process initially          |
| Containers          | Not in v0.1                   |
| Messaging           | Not in v0.1                   |
| OpenClaw            | Later integration             |

---

# 29. Architectural rules worth keeping

### 1. Factory Dust owns state.

Models do not decide task lifecycle.

### 2. Models request tools.

They do not receive unrestricted machine access.

### 3. Validate every model response.

Treat LLM output exactly like untrusted network input.

### 4. Models are replaceable.

Agents depend on logical roles, not vendor-specific model names.

### 5. Local models perform volume work.

Frontier models perform high-value reasoning and review.

### 6. Every important action emits an event.

This becomes the basis for observability, UI, messaging, debugging, and analytics.

### 7. Every coding task gets an isolated workspace.

Use Git worktrees first.

### 8. Keep the workflow deterministic around the nondeterministic parts.

The less autonomy required to achieve the desired result, the more reliable the factory becomes.

---

# 30. First practical milestone

The first genuinely useful end-to-end test should be:

```text
User:
"Add one validated field to an existing Fastify endpoint."

             ↓

OpenAI planner
             ↓

Qwen local worker
             ↓

read/search/edit
             ↓

pnpm test
             ↓

git diff
             ↓

OpenAI reviewer
             ↓

PASS
```

Once that works reliably, you have the actual foundation.

Everything after that is expansion rather than speculation.

---

# References

- LM Studio OpenAI-compatible API  
  https://lmstudio.ai/docs/developer/openai-compat

- LM Studio tool calling  
  https://beta.lmstudio.ai/docs/developer/openai-compat/tools

- LM Studio local API server  
  https://lmstudio.ai/docs/developer/core/server

- Fastify documentation  
  https://fastify.dev/docs/latest/

- Drizzle SQLite documentation  
  https://orm.drizzle.team/docs/sqlite/get-started-sqlite

- Zod documentation  
  https://zod.dev/

- Vitest documentation  
  https://vitest.dev/

- Pino documentation  
  https://getpino.io/

- Node.js releases  
  https://nodejs.org/en/blog/release
