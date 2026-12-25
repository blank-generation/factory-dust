# Factory Dust HTTP API

The injected Fastify transport provides the task-service API. `createApiServer(service)` builds it; `listenApiServer(app, port)` binds only `127.0.0.1` (default port 4040). Call `app.close()` to release the listener. Server construction does not start a task runner. Production database/model/runner composition remains an integration step.

Factory Dust v0.1 is a trusted-repository local prototype, not a sandbox. Verification executes operator-configured commands against model-edited repository code with host-user privileges. Worktrees isolate edits, not processes or credentials. Use only operator-allowlisted, trusted repositories.

## Endpoints

| Method | Path                | Success | Response                                                           |
| ------ | ------------------- | ------- | ------------------------------------------------------------------ |
| GET    | `/`                 | 200     | Local web UI (HTML)                                                |
| GET    | `/ui.js`, `/ui.css` | 200     | UI assets                                                          |
| GET    | `/repositories`     | 200     | `{ repositories: [{ root, allowedTools, verificationCommands }] }` |
| GET    | `/tasks`            | 200     | `{ tasks }` most recent first; `limit` 1–200 (default 50)          |
| POST   | `/tasks`            | 201     | Persisted queued task; `Location: /tasks/:id`                      |
| GET    | `/tasks/:id`        | 200     | Task                                                               |
| GET    | `/tasks/:id/events` | 200     | `{ events, nextSequence }`                                         |
| POST   | `/tasks/:id/cancel` | 202     | Task with persisted cancellation intent                            |

Creation accepts JSON with `objective`, `repositoryRoot`, optional `baseRef` (defaults to `HEAD`), and optional complete `budgets`. Permissions and policy are operator-owned and cannot be submitted. Cancellation takes no body or `{}`; its acknowledgement does not mean execution has already stopped.

Event queries accept `afterSequence` (exclusive nonnegative integer cursor) and `limit` (1–1000, default 100). Start without a cursor. If `nextSequence` is non-null, use it as the next `afterSequence`. When polling after the end, use the last observed event sequence. Unknown fields and repeated query parameters are rejected.

## Local web UI

`GET /` serves a dependency-free test console that lists tasks, submits a task, shows a task's ordered events, and cancels. It is a pure API client — no orchestration logic, no credentials — and polls every 2 seconds. Scenario presets (repository, objective, base ref) are stored in the browser's `localStorage`. The UI has **no authentication**; like the API it is loopback-only and any local process can submit tasks. Assets are embedded in `src/adapters/api/ui.ts` and served with a restrictive `Content-Security-Policy`.

## Host and origin checks

Every request must have a `Host` of `127.0.0.1` or `localhost`, with any port. If an `Origin` header is present, it must be `http://` followed by that same host and port. Anything else returns 403 `policy_denied`. This blocks DNS rebinding from web pages; it is not authentication (D-030).

## Validation and errors

Shared Zod schemas are exported from `src/contracts/http.ts` for API and CLI use. Requests are limited to 64 KiB; malformed service responses return 500. Task IDs must match the domain identifier format. Errors have the form `{ "error": { "code", "message", "retryable", "details" } }`.

Invalid requests return 400; denied policy 403; unknown IDs/routes 404; conflicts and invalid transitions 409; oversized bodies 413; unsupported media types 415. Unexpected server errors return a generic 500 response without stack traces or internal error details.
