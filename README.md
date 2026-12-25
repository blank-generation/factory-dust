# Factory Dust

Factory Dust runs coding tasks on a small local model, supervised by a frontier model. You submit an objective; it returns a verified, reviewed change in a separate Git worktree, leaving your checkout untouched.

1. A **frontier model** plans the task.
2. A **local model** (for example, one served by LM Studio) edits code through a few policy-checked tools. It has no shell.
3. **Your own commands**, such as tests or linters, verify the result. A task cannot complete unless they all pass.
4. A **frontier model** reviews the full diff. Rejected work goes back for repair, up to a fixed limit.

Tasks, events, tool calls and verification results are stored in SQLite, and tasks interrupted by a crash can resume.

> [!WARNING]
> **Factory Dust is not a sandbox.** Verification runs your configured commands against model-edited code, with your user account's full privileges. Worktrees protect your checkout, not your files, credentials or network. Only use it with repositories you trust.
>
> Repository content is also sent to the frontier provider you configure. The local API has no authentication, so any process on your machine can submit tasks.

**Status:** experimental v0.1. It runs one task at a time, and its interfaces may change.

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
- [Decision log](docs/DECISIONS.md) and [backlog](docs/BACKLOG.md)

## Development

```bash
corepack pnpm check
```

This runs formatting, lint, type checks, tests and a build. It needs no real model. Read [AGENTS.md](AGENTS.md) before changing code; it applies to human and AI contributors.

## License

[MIT](LICENSE)
