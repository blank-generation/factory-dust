# Local AI / Hybrid Software Factory

## Overall Project Document

**Project status:** Early architecture / Phase 1  
**Initial target machine:** MacBook Pro, Apple M4 Pro, 24 GB unified memory  
**Long-term direction:** Local-first multi-agent system with frontier-model supervision and optional remote messaging/control

---

# 1. Project Vision

The goal of this project is to build a **local-first software factory** where inexpensive local models perform most routine work while stronger frontier models supervise, plan, review, and verify outcomes.

The system should eventually behave less like a single chatbot and more like a small engineering organization:

```text
User / Operator
      │
      ▼
Frontier Supervisor
      │
      ├── plans
      ├── reviews
      ├── escalates
      └── resolves ambiguity
      │
      ▼
Local Worker Agents
      │
      ├── inspect repositories
      ├── write code
      ├── run tests
      ├── refactor
      ├── research
      └── apply feedback
      │
      ▼
Tools / Workspaces / Services
```

The long-term system should:

- keep most inference local
- minimize frontier-model usage
- support replaceable models and providers
- isolate agent work safely
- expose all actions through an auditable task system
- support remote messaging and control
- scale from one MacBook to a dedicated local AI server
- remain understandable and debuggable

The project should avoid becoming dependent on one model, one vendor, or one agent framework.

---

# 2. Core Idea

The central operating model is:

```text
Local models do volume work.

Frontier models do high-value reasoning.
```

Examples:

### Local worker responsibilities

- read files
- search code
- make narrow code changes
- write tests
- run tests
- refactor
- generate documentation
- perform repetitive transformations
- apply reviewer feedback

### Frontier model responsibilities

- decompose vague goals into plans
- make architectural decisions
- review diffs
- verify requirements
- identify failures
- resolve ambiguity
- decide whether a task should be escalated
- handle difficult tasks directly when necessary

This creates a hybrid cost and capability model.

```text
             Inference Volume

Local        █████████████████████████████████████

Frontier     █████
```

The aim is not to make local models as capable as frontier models.

The aim is to create enough structure around local models that they can reliably handle a large portion of practical work.

---

# 3. Project Principles

## 3.1 Local-first, not local-only

The system should prefer local inference where it is sufficient.

It should use frontier inference where it creates meaningful value.

Do not force weak local models to solve problems that would cost more in retries than a single strong-model call.

---

## 3.2 Models are replaceable

No core workflow should depend directly on:

```text
Qwen
OpenAI
Anthropic
Google
LM Studio
Ollama
OpenRouter
```

These are providers or runtimes.

Factory logic should use logical model roles:

```text
worker
planner
reviewer
architect
researcher
vision
```

Configuration decides what model currently fills each role.

---

## 3.3 The system owns state

LLMs should not be responsible for deciding the current lifecycle state of a task.

The orchestration layer owns:

- task state
- retries
- iteration budgets
- permissions
- escalation policy
- completion status

Models provide proposals and outputs.

---

## 3.4 Tools are explicit

Agents should not begin with unrestricted machine access.

They should request capabilities through controlled tools.

Examples:

```text
read_file
write_file
search_files
git_diff
run_tests
browser_search
create_worktree
```

This creates a stable security boundary.

---

## 3.5 Every meaningful action is observable

The system should record:

- task creation
- model runs
- prompts
- tool requests
- tool results
- diffs
- test results
- review results
- costs
- durations
- failures

Observability is part of the architecture, not something added after the system starts behaving strangely at 3 AM.

---

## 3.6 Start with one worker

Do not begin with a fictional company of twenty agents.

The initial useful architecture is:

```text
1 planner
1 local worker
1 reviewer
```

Add workers only when there is a measurable reason.

---

# 4. Overall Architecture

```text
                         ┌─────────────────────┐
                         │ User / Operator     │
                         └──────────┬──────────┘
                                    │
                          future ingress layer
                                    │
                 ┌──────────────────┴─────────────────┐
                 │                                    │
                 ▼                                    ▼
          CLI / Web UI                         OpenClaw / Messaging
                                                      │
                                                      │
                                                      ▼
                                          WhatsApp / Telegram /
                                          Signal / Discord / etc.
                 │                                    │
                 └────────────────┬───────────────────┘
                                  │
                                  ▼
                         ┌───────────────────┐
                         │   Factory Dust    │
                         │                   │
                         │ Task state        │
                         │ Workflow          │
                         │ Permissions       │
                         │ Events            │
                         │ Retry policy      │
                         │ Escalation        │
                         └─────────┬─────────┘
                                   │
                   ┌───────────────┼────────────────┐
                   │               │                │
                   ▼               ▼                ▼
               Planner          Worker           Reviewer
             frontier AI        local AI        frontier AI
                   │               │                │
                   └───────────────┼────────────────┘
                                   │
                                   ▼
                            Tool Runtime
                                   │
          ┌────────────────────────┼────────────────────────┐
          │                        │                        │
          ▼                        ▼                        ▼
      Files / Git              Shell / Tests           Browser / MCP
          │
          ▼
     Workspaces
          │
          ▼
   Git worktrees
```

---

# 5. Major Components

# 5.1 Factory Dust

Factory Dust is the central orchestration service.

It owns:

- task creation
- task status
- planning
- execution loops
- reviewer loops
- model routing
- tool permissions
- iteration limits
- escalation
- event storage
- audit history

It should be completely usable without messaging or OpenClaw.

Factory Dust is documented separately in:

```text
factory-dust-v0.1.md
```

---

# 5.2 Model Gateway

The model gateway provides one internal interface for all models.

Conceptually:

```text
Factory Dust
     │
     ▼
Model Gateway
     │
     ├── Local inference
     │     └── LM Studio / MLX / llama.cpp
     │
     ├── OpenAI
     │
     ├── OpenRouter
     │
     └── future providers
```

Initial implementation can remain very simple:

```ts
interface ModelProvider {
  generate(request: ModelRequest): Promise<ModelResponse>;
}
```

Later, a gateway such as LiteLLM can be introduced if provider routing becomes sufficiently complicated.

Do not require LiteLLM in Phase 1.

---

# 5.3 Local Inference

Initial runtime:

```text
LM Studio
```

Initial worker:

```text
Qwen3.5-4B
```

Target hardware:

```text
MacBook Pro
M4 Pro
24 GB unified memory
```

LM Studio is useful initially because it provides:

- Apple Silicon support
- easy model management
- OpenAI-compatible API
- model swapping
- local-only operation

Factory Dust should only depend on the OpenAI-compatible API surface.

This keeps migration easy.

Future inference runtimes could include:

```text
MLX
llama.cpp
Ollama
vLLM
```

---

# 5.4 Frontier Inference

Initial frontier provider:

```text
OpenAI
```

Initial roles:

```text
planner
reviewer
```

Later roles may include:

```text
architect
incident-resolver
research-supervisor
task-router
```

The frontier layer should be used strategically rather than for every operation.

---

# 5.5 Tool Runtime

Agents interact with the machine through explicit tools.

Initial tools:

```text
read_file
write_file
search_files
run_tests
git_diff
```

Later:

```text
git_commit
browser_search
browser_open
http_request
database_query
MCP tools
issue_tracker
GitHub
deployment tools
```

Tool calls must be:

- validated
- permission checked
- logged
- constrained to task scope

---

# 5.6 Workspace Manager

Every coding task should operate inside an isolated workspace.

Initial approach:

```text
Git worktrees
```

Example:

```text
repo/
├── main checkout
└── .factory/
    └── worktrees/
        ├── task-001/
        ├── task-002/
        └── task-003/
```

Later isolation may become:

```text
Git worktree
     ↓
Docker container
     ↓
sandbox / VM
```

Worktrees are enough for the first phase.

---

# 5.7 Persistence and Event Store

Initial persistence:

```text
SQLite
```

Store:

```text
tasks
task_events
agent_runs
tool_calls
```

The event store becomes the foundation for:

- logs
- debugging
- CLI output
- dashboard
- notifications
- analytics
- cost tracking
- remote monitoring

---

# 5.8 Messaging Layer

Messaging should be added only after Factory Dust works.

Recommended future gateway:

```text
OpenClaw
```

Potential channels:

```text
Telegram
WhatsApp
Signal
Discord
Slack
iMessage
```

OpenClaw should remain a client of Factory Dust.

Architecture:

```text
Telegram
   │
   ▼
OpenClaw
   │
   ▼
Factory Dust API
   │
   ▼
Agent workflow
```

Example interaction:

```text
User:
"Fix issue #342 in extraa-api"

            ↓

OpenClaw
            ↓

POST /tasks
            ↓

Factory Dust
            ↓

Planner
            ↓

Local worker
            ↓

Tests
            ↓

Reviewer
            ↓

Complete
            ↓

OpenClaw:
"Task complete. Tests passed. Diff ready."
```

This keeps messaging concerns outside the orchestration engine.

---

# 6. Initial Technical Stack

| Layer               | Recommended                    |
| ------------------- | ------------------------------ |
| Language            | TypeScript                     |
| Runtime             | Node.js 24 LTS                 |
| Package manager     | pnpm                           |
| HTTP                | Fastify                        |
| Validation          | Zod                            |
| Database            | SQLite                         |
| ORM                 | Drizzle                        |
| Local inference     | LM Studio                      |
| Initial local model | Qwen3.5-4B                     |
| Frontier provider   | OpenAI                         |
| Process execution   | Execa                          |
| Workspace isolation | Git worktrees                  |
| Logging             | Pino                           |
| Tests               | Vitest                         |
| Messaging           | OpenClaw later                 |
| Provider gateway    | custom abstraction first       |
| LiteLLM             | optional later                 |
| OpenRouter          | optional remote provider layer |

---

# 7. Why OpenRouter Is Not the Core

OpenRouter is useful for:

- accessing many hosted models
- model fallbacks
- provider abstraction
- centralized remote billing

But OpenRouter does not manage:

- local execution
- tool permissions
- task state
- planner/reviewer loops
- Git workspaces
- local workers
- task retries
- semantic verification

It should be considered an optional **remote inference provider**, not the orchestration layer.

Example later:

```text
Factory Dust
     │
     ▼
Model Gateway
     │
     ├── LM Studio
     ├── OpenAI
     └── OpenRouter
```

---

# 8. Why OpenClaw Is Not the Core

OpenClaw is useful for:

- messaging
- sessions
- channel integration
- agent access
- routing incoming messages

Factory Dust is useful for:

- deterministic workflow
- task lifecycle
- workspace isolation
- reviewer loops
- audit history
- execution policy

Therefore:

```text
OpenClaw = interaction layer

Factory Dust = execution control plane
```

They complement one another.

---

# 9. Main Workflow

Initial coding workflow:

```text
TASK
 │
 ▼
PLAN
 │
 ▼
LOCAL EXECUTION
 │
 ▼
TEST / VALIDATE
 │
 ▼
FRONTIER REVIEW
 │
 ├──────── PASS ─────────► COMPLETE
 │
 └──────── FAIL
             │
             ▼
         LOCAL REPAIR
             │
             └────────────► REVIEW
```

Retry budget:

```text
maximum revisions: 3
```

If exhausted:

```text
BLOCKED
```

Later:

```text
BLOCKED
   │
   ▼
FRONTIER TAKEOVER
```

---

# 10. Example Task

Input:

```text
Add cursor pagination to the users endpoint.
```

Planner returns:

```text
1. Inspect users route.
2. Inspect repository query.
3. Add pagination parameters.
4. Add database pagination.
5. Add tests.
6. Run test suite.
```

Local worker:

```text
reads source
edits route
edits repository
writes tests
runs tests
```

Reviewer receives:

```text
original objective
plan
acceptance criteria
git diff
test output
worker summary
```

Reviewer returns:

```text
PASS
```

or:

```text
FAIL

- page size is not bounded
- malformed cursor causes 500
```

Local worker receives only the actionable feedback and revises.

---

# 11. Security Model

Agent systems should be treated as untrusted execution systems.

Initial rules:

## Models may not:

- execute arbitrary shell
- access files outside workspace
- modify system configuration
- install arbitrary packages
- access secrets unless explicitly granted
- trigger external actions without permission

## Models may:

- request registered tools
- inspect task workspace
- edit task workspace
- run approved test commands
- inspect Git state

Every tool call should have:

```text
task
agent
tool
input
output
timestamp
success / failure
```

Later introduce risk classes:

```text
READ
WRITE
EXECUTE
EXTERNAL
DESTRUCTIVE
```

Different tasks and agents can have different allowed classes.

---

# 12. Cost Strategy

The system should optimize total task cost, not simply API cost.

A weak model that retries twenty times may be more expensive operationally than one frontier call.

Suggested policy:

```text
Simple / repetitive
    ↓
local

Architectural / ambiguous
    ↓
frontier

Local failure #1
    ↓
retry with reviewer feedback

Local failure #2
    ↓
stronger planning / context

Local failure #3
    ↓
escalate
```

Track:

- local inference time
- frontier tokens
- retries
- successful completion
- human intervention
- model used
- task type

This data will later inform routing automatically.

---

# 13. Phase Roadmap

# Phase 1 — Factory Dust

Target:

```text
MacBook M4 Pro
```

Build:

- task API
- SQLite persistence
- event log
- model abstraction
- OpenAI planner
- Qwen local worker
- frontier reviewer
- tool runtime
- Git worktrees
- reviewer loop
- CLI

Success condition:

A small coding task can move from natural-language objective to reviewed passing implementation without manual file editing.

---

# Phase 2 — Reliability

Add:

- stronger schemas
- resumable tasks
- crash recovery
- timeout handling
- cancellation
- context limits
- file summarization
- test policies
- cost tracking
- model metrics
- retry strategies

Success condition:

Factory Dust can run repeatedly without manually resetting broken state.

---

# Phase 3 — Messaging / Remote Control

Add:

```text
OpenClaw
Telegram
possibly WhatsApp
```

Capabilities:

- submit tasks
- check task status
- receive completion messages
- approve risky operations
- request task summaries

Example:

```text
"Factory, update the coupon API tests."

"Task 174 started."

"Reviewer found two problems."

"Revision completed."

"Task 174 passed."
```

---

# Phase 4 — Dashboard

Add a lightweight web UI.

Views:

```text
Active Tasks
Task History
Agent Runs
Tool Calls
Model Usage
Costs
Failures
Workspaces
```

Potential stack:

```text
React
Vite
TanStack Query
```

The dashboard consumes the existing Factory API and event stream.

---

# Phase 5 — Multiple Workers

Introduce worker specializations only when useful.

Example:

```text
worker-code-small
worker-code-large
worker-research
worker-tests
worker-docs
```

Task router selects based on:

- task type
- complexity
- required tools
- historical success
- cost

Avoid “multi-agent” designs where workers mostly spend tokens talking to each other.

---

# Phase 6 — Dedicated AI Machine

Move local inference off the laptop.

Architecture:

```text
MacBook / Operator
       │
       ▼
Factory Controller
       │
       ├──── OpenAI
       │
       └──── Local AI Server
                 │
                 ├── Qwen worker
                 ├── larger coding model
                 ├── embedding model
                 └── future multimodal model
```

Potential hardware:

```text
Linux workstation
NVIDIA GPU
large RAM pool
NVMe storage
```

At this stage:

```text
LM Studio
```

may be replaced by:

```text
vLLM
llama.cpp server
other production inference runtime
```

Factory Dust should not need significant changes.

---

# Phase 7 — Software Factory

Eventually:

```text
                       Frontier Supervisor
                               │
                        ┌──────┴──────┐
                        │             │
                   Architect      Reviewer
                        │             │
                        └──────┬──────┘
                               │
           ┌───────────────────┼───────────────────┐
           │                   │                   │
           ▼                   ▼                   ▼
      Backend Worker      Frontend Worker      Test Worker
           │                   │                   │
           └───────────────────┼───────────────────┘
                               │
                          Integration
                               │
                            Review
```

This phase should only happen after single-worker execution is reliable.

---

# 14. Potential Future Capabilities

Once the base architecture is stable:

## Software development

- issue implementation
- bug fixes
- refactors
- documentation
- tests
- migration assistance
- code review
- dependency upgrades

## Infrastructure

- inspect server state
- propose changes
- review logs
- deploy approved builds
- monitor services

## Research

- web research
- document analysis
- comparison tasks
- technical reconnaissance

## Business operations

- prepare reports
- analyze CSV/database exports
- draft documentation
- summarize project state

## Creative / media workflows

Potentially later:

- asset organization
- metadata extraction
- content pipelines
- image/video processing task orchestration

---

# 15. Memory Strategy

Do not add a vector database immediately.

Initial memory should be explicit:

```text
Task history
Agent run history
Workspace state
Project configuration
Project-specific instructions
```

Later memory layers can include:

```text
short-term task memory
project memory
semantic document retrieval
organization knowledge
```

If vector retrieval is added, it should solve a demonstrated context problem rather than existing because agent architecture diagrams traditionally contain a cylinder labelled “Vector DB.”

---

# 16. Project Configuration

Each repository could eventually contain:

```text
.factory.yaml
```

Example:

```yaml
project:
  name: extraa-api

commands:
  test: pnpm test
  lint: pnpm lint
  typecheck: pnpm typecheck

permissions:
  worker:
    - read_file
    - write_file
    - search_files
    - run_tests
    - git_diff

paths:
  allowed:
    - src/
    - test/

  denied:
    - .env
    - secrets/
    - production/
```

This gives the factory project-specific operating rules.

---

# 17. Human Approval

Human approval should remain available for high-risk actions.

Example classes:

```text
SAFE
- read files
- search
- run tests

CONTROLLED
- edit files
- add dependencies
- create branches

APPROVAL REQUIRED
- deploy
- push
- merge
- database migration
- send email
- modify cloud resources
```

Remote messaging later becomes particularly useful here.

Example:

```text
Factory:
"Task 218 requires running a production database migration.
Approve?"
```

This is a better use of messaging than merely turning Telegram into another chat window.

---

# 18. Observability

Eventually track:

## Per task

- duration
- status
- iterations
- human interventions
- final reviewer score/result

## Per model

- total calls
- tokens
- latency
- success rate
- task type performance

## Per tool

- calls
- failures
- average duration

## Per workflow

- local completion percentage
- frontier escalation percentage
- cost per successful task

The system can later use this historical data to choose models intelligently.

---

# 19. Model Routing Strategy

Initial routing can remain static.

```text
planner   → OpenAI
worker    → Qwen local
reviewer  → OpenAI
```

Later:

```text
Task classifier
      │
      ├── tiny change
      │      ↓
      │   local 4B
      │
      ├── medium change
      │      ↓
      │   local larger model
      │
      └── difficult / ambiguous
             ↓
          frontier
```

Eventually routing can use historical success rates.

Example:

```text
Qwen 4B
success on documentation tasks: 94%

Qwen 4B
success on schema migrations: 41%
```

Factory Dust can then route schema migrations differently.

---

# 20. Project Repository Strategy

Initially maintain two documents:

```text
PROJECT.md
factory-dust-v0.1.md
```

Suggested future repository:

```text
local-ai-factory/
├── PROJECT.md
├── docs/
│   ├── factory-dust-v0.1.md
│   ├── security.md
│   ├── model-routing.md
│   └── messaging.md
│
├── factory-dust/
├── factory-cli/
└── factory-ui/
```

Do not split into separate applications until there is working code.

---

# 21. First Milestone

The first meaningful demonstration should be deliberately small.

Repository:

```text
existing TypeScript API
```

Task:

```text
"Add one validated optional field to an existing endpoint and update tests."
```

Flow:

```text
CLI
 ↓
Factory Dust
 ↓
OpenAI planner
 ↓
Qwen local worker
 ↓
controlled tools
 ↓
tests
 ↓
git diff
 ↓
OpenAI reviewer
 ↓
PASS / revision
 ↓
complete
```

The milestone is successful when this works reliably multiple times.

Not once.

A demo that succeeds once is theatre.

A workflow that succeeds repeatedly is infrastructure.

---

# 22. Definition of Success

The project is successful if it eventually allows tasks such as:

```text
"Fix issue #312."
```

to be submitted remotely and handled through:

```text
planning
local execution
testing
review
revision
completion
```

with the user primarily involved when:

- requirements are ambiguous
- risk is high
- local attempts repeatedly fail
- approval is needed

The system should feel like supervising a small engineering function rather than manually prompting individual models.

---

# 23. Near-Term Build Order

Recommended order:

```text
1. Factory Dust skeleton
2. SQLite + event store
3. Model provider abstraction
4. OpenAI planner
5. Tool runtime
6. Qwen local worker
7. Reviewer
8. Revision loop
9. Git worktrees
10. CLI
11. Reliability work
12. OpenClaw / messaging
13. Dashboard
14. Dedicated inference server
15. Multiple workers
```

Do not reverse this order because a messaging bot with no reliable worker behind it is mostly an expensive way to receive disappointing notifications.

---

# 24. Immediate Environment

Initial development environment:

```text
Machine:
MacBook Pro
Apple M4 Pro
24 GB unified memory

Local inference:
LM Studio

Worker:
Qwen3.5-4B

Factory:
Node.js + TypeScript

Supervisor:
OpenAI
```

This machine is sufficient for Phase 1.

The goal of this phase is not maximum model throughput.

It is to validate the architecture and determine:

- how often local models succeed
- what tooling they need
- when frontier escalation helps
- how much context is required
- where orchestration breaks down
- what hardware is worth purchasing later

Hardware decisions should follow measured workload rather than precede it.

---

# 25. Long-Term Architecture

```text
                          User
                           │
            ┌──────────────┼───────────────┐
            │              │               │
          Web UI        Messaging         CLI
            │              │               │
            └──────────────┼───────────────┘
                           │
                           ▼
                    Factory Controller
                           │
             ┌─────────────┼─────────────┐
             │             │             │
             ▼             ▼             ▼
          Planner        Router        Reviewer
        frontier AI                  frontier AI
                           │
                           ▼
                    Worker Scheduler
                           │
       ┌───────────────────┼───────────────────┐
       │                   │                   │
       ▼                   ▼                   ▼
    Local 4B           Local 14B          Cloud Worker
       │                   │                   │
       └───────────────────┼───────────────────┘
                           │
                           ▼
                      Tool Runtime
                           │
               ┌───────────┼────────────┐
               │           │            │
               ▼           ▼            ▼
             Git        Browser       Services
               │
               ▼
          Sandboxed Workspaces
```

This is the destination.

The first version should remain far smaller.

---

# 26. Guiding Rule

The most important project rule is:

> **Build deterministic infrastructure around probabilistic models.**

The models can change monthly.

The orchestration, auditability, permissions, task state, and interfaces should survive those changes.

That is what makes the system worth building rather than merely chaining together whichever agent framework is fashionable this week.
