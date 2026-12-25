# Factory Dust

[![CI](https://github.com/blank-generation/factory-dust/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/blank-generation/factory-dust/actions/workflows/ci.yml)

A local-first coding agent orchestrator that combines frontier model planning and review with local model execution, automated verification and persistent task state.

You submit an objective; it returns a verified, reviewed change in a separate Git worktree, leaving your checkout untouched.

1. A **frontier model** plans the task.
2. A **local model** (for example, one served by LM Studio) edits code through a few policy-checked tools. It has no shell.
3. **Your own commands**, such as tests or linters, verify the result. A task cannot complete unless they all pass.
4. A **frontier model** reviews the full diff. Rejected work goes back for repair, up to a fixed limit.

```mermaid
flowchart TD
    you(["You: web UI, CLI or HTTP API"]) -->|objective| plan
    plan["Plan<br/>frontier model"] --> work["Edit code<br/>local model, limited tools"]
    work --> verify{"Verify<br/>your commands"}
    verify -->|fail| work
    verify -->|pass| review{"Review the diff<br/>frontier model"}
    review -->|changes requested| work
    review -->|approved| done(["Reviewed change in its own Git worktree"])
```

The orchestrator, not a model, controls each step, along with permissions and budgets. If repairs run out, the task stops as blocked.

Tasks, events, tool calls and verification results are stored in SQLite, and tasks interrupted by a crash can resume.

> [!WARNING]
> **Factory Dust is not a sandbox.** Verification runs your configured commands against model-edited code, with your user account's full privileges. Worktrees protect your checkout, not your files, credentials or network. Only use it with repositories you trust.
>
> Repository content is also sent to the frontier provider you configure. The local API has no authentication, so any process on your machine can submit tasks.

**Status:** experimental v0.1. It runs one task at a time, and its interfaces may change.

## Vision

The goal is a local-first software factory: you say "fix issue #312", from wherever you are, and it is planned, built, tested, reviewed and revised without you prompting each step. It should feel like supervising a small engineering team rather than chatting with individual models.

> Local models do volume work. Frontier models do high-value reasoning.

Small local models don't need to match frontier models. With enough structure around them, they should be able to handle most routine work reliably, at a fraction of the cost. You step in when requirements are unclear, the risk is high, approval is needed, or local attempts keep failing.

A few principles guide the design:

- **Local-first, not local-only.** Use a frontier model when it costs less than a weak model's retries.
- **The system owns state.** Models propose; the orchestrator controls permissions, budgets and completion.
- **Models are replaceable.** No workflow should depend on one model, vendor or agent framework.
- **Every meaningful action is recorded.** You should be able to see what happened, and why.
- **Reliability before scale.** A demo that succeeds once is theatre. A workflow that succeeds repeatedly is infrastructure.

### Where it's heading

Today, Factory Dust is the first piece: one planner, one local worker and one reviewer, working on one task at a time. The rough order from here:

1. **Reliability and safety:** process sandboxing, and cost and model metrics
2. **Remote control:** submit tasks, get updates and approve risky actions from a messaging app
3. **Dashboard:** task history, model usage, costs and failures in one place
4. **Specialized workers:** several local models, with each task routed by difficulty and past success
5. **Dedicated hardware:** local inference on its own machine instead of a laptop

These are plans, not promises. The [project vision document](docs/local-ai-hybrid-software-factory-project.md) has the full picture.

## Requirements

- Node.js 24 and Corepack-enabled pnpm
- Git, and [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) for file search
- A local OpenAI-compatible model server with tool calling, such as [LM Studio](https://lmstudio.ai/)
- An API key for a frontier provider: OpenAI, DeepSeek, Anthropic or another OpenAI-compatible endpoint

## Quick start

```bash
corepack pnpm install
corepack pnpm build
cp .env.example .env
cp factory.policy.example.json factory.policy.json
```

In `.env`, set `LOCAL_WORKER_MODEL`, `FRONTIER_PROVIDER`, `FRONTIER_API_KEY`, `PLANNER_MODEL` and `REVIEWER_MODEL`.

In `factory.policy.json`, set:

- `worktreeRoot`: an absolute path outside your repository, where worktrees are created
- `root`: the absolute path of the repository to work on, which must have no uncommitted changes
- the paths the model may read and write, the file extensions it may write, and the paths it must never touch
- the verification commands to run

Worktrees start without untracked files such as `node_modules`, so choose verification commands that work in a fresh checkout.

Start your local model server, then:

```bash
corepack pnpm start
```

Open <http://127.0.0.1:4040/> to submit and follow tasks, or use the CLI:

```bash
corepack pnpm cli submit --repository /absolute/repo --objective "Add a tested greeting"
corepack pnpm cli status <task-id>
```

When a task completes, its status includes the worktree path. Inspect the change there and merge it yourself; Factory Dust does not commit, push or delete worktrees.

## Documentation

- [Runbook](docs/runbook.md): configuration, recovery, limitations and troubleshooting
- [CLI](docs/cli.md) and [HTTP API](docs/http-api.md)
- [Benchmark plan](docs/benchmark.md): how the local-worker approach will be tested against frontier-only execution
- [Decision log](docs/DECISIONS.md) and [backlog](docs/BACKLOG.md)

## Development

```bash
corepack pnpm check
```

This runs formatting, lint, type checks, tests and a build. It needs no real model. Read [AGENTS.md](AGENTS.md) before changing code; it applies to human and AI contributors.

## License

[MIT](LICENSE)
