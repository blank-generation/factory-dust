# Factory Dust CLI

Build once with `pnpm build`, then use `pnpm cli` (or `node dist/cli/main.js`). The API must already be listening; the CLI does not start the server or task runner.

```sh
pnpm cli submit --repository /absolute/repository --objective "Add a tested greeting" --base-ref main
pnpm cli status task_example
pnpm cli events task_example --after-sequence 0 --limit 100
pnpm cli cancel task_example
pnpm cli --help
```

Each command accepts `--url http://127.0.0.1:4040` to choose the local API port. Options follow the command. `submit` uses operator-configured budgets and policy; `base-ref` defaults to `HEAD`. Quote objectives containing spaces. No files are read or edited by the CLI.

Successful commands print one JSON object to stdout. `events` returns one page; use `nextSequence` as the next `--after-sequence` until it is null. `cancel` reports cancellation intent, not immediate termination. `status` does not wait for completion.

Exit codes: **0** successful HTTP operation, **1** server/transport/response failure, **2** invalid arguments. Reading a blocked or failed task is a successful status request and exits 0. Errors are JSON on stderr. Requests time out after 30 seconds and are never retried automatically, including task submission; if a submission response is lost, inspect server state before resubmitting.

The CLI uses the shared API schemas in `src/contracts/http.ts`. See [HTTP API](http-api.md) for the response and error contracts and local trusted-repository posture. Production service composition remains the integration follow-up.
