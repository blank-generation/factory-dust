import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import {
  createApiServer,
  listenApiServer,
  type ApiTaskService,
} from "../../src/adapters/api/index.js";
import { TaskService } from "../../src/application/tasks/task-service.js";
import {
  ApiErrorResponseSchema,
  EventPageResponseSchema,
  RepositoryListResponseSchema,
  TaskListResponseSchema,
  TaskResponseSchema,
} from "../../src/contracts/http.js";
import { FactoryError, type Task } from "../../src/domain/index.js";
import { FakeClock, FakeIds, MemoryStore, task } from "../tasks/fakes.js";

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function fixture(overrides: Partial<ApiTaskService> = {}): FastifyInstance {
  const store = new MemoryStore();
  const base = task();
  const service = new TaskService({
    tasks: store,
    events: store,
    clock: new FakeClock(),
    ids: new FakeIds(),
    configuration: {
      defaultBudgets: base.budgets,
      policyFor: (root) => (root === "/repo" ? base.policy : null),
    },
  });
  const app = createApiServer({
    createTask: (input) => service.createTask(input),
    getTask: (id) => service.getTask(id),
    listTasks: (limit) => service.listTasks(limit),
    listEvents: (input) => service.listEvents(input),
    cancelTask: (id) => service.cancelTask(id),
    ...overrides,
  });
  apps.push(app);
  return app;
}

describe("loopback request validation", () => {
  it.each([
    { host: "evil.example:4040" },
    { host: "127.0.0.1.evil.example" },
    { host: "localhost.evil.example:4040" },
    { host: "evil.example:4040", origin: "http://evil.example:4040" },
    { host: "127.0.0.1:4040", origin: "http://evil.example" },
    { host: "127.0.0.1:4040", origin: "http://127.0.0.1:3000" },
    { host: "127.0.0.1:4040", origin: "null" },
  ])("rejects foreign headers %j before the service", async (headers) => {
    let called = false;
    const app = fixture({
      createTask: () => {
        called = true;
        return Promise.reject(new Error("unreachable"));
      },
    });
    const created = await app.inject({
      method: "POST",
      url: "/tasks",
      headers,
      payload: { objective: "x", repositoryRoot: "/repo" },
    });
    expect(created.statusCode).toBe(403);
    expect(ApiErrorResponseSchema.parse(created.json()).error.code).toBe(
      "policy_denied",
    );
    expect(called).toBe(false);
    for (const url of ["/", "/tasks", "/unknown"]) {
      expect((await app.inject({ url, headers })).statusCode).toBe(403);
    }
  });

  it.each([
    { host: "127.0.0.1:4040" },
    { host: "LOCALHOST:4040" },
    { host: "127.0.0.1:4040", origin: "http://127.0.0.1:4040" },
    { host: "localhost:4040", origin: "http://localhost:4040" },
  ])("accepts local headers %j", async (headers) => {
    const response = await fixture().inject({ url: "/tasks", headers });
    expect(response.statusCode).toBe(200);
  });
});

describe("HTTP task API", () => {
  it("creates, reads, cancels idempotently, and paginates persisted events", async () => {
    const app = fixture();
    const created = await app.inject({
      method: "POST",
      url: "/tasks",
      payload: { objective: "Implement change", repositoryRoot: "/repo" },
    });
    expect(created.statusCode).toBe(201);
    const task = TaskResponseSchema.parse(created.json());
    expect(task.status).toBe("queued");
    expect(task.baseRef).toBe("HEAD");
    expect(created.headers.location).toBe(`/tasks/${task.id}`);
    const read = await app.inject(`/tasks/${task.id}`);
    expect(read.statusCode).toBe(200);
    expect(TaskResponseSchema.parse(read.json())).toEqual(task);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const cancelled = await app.inject({
        method: "POST",
        url: `/tasks/${task.id}/cancel`,
      });
      expect(cancelled.statusCode).toBe(202);
      expect(TaskResponseSchema.parse(cancelled.json()).status).toBe("queued");
      expect(
        TaskResponseSchema.parse(cancelled.json()).cancellationRequestedAt,
      ).not.toBeNull();
    }
    const page = EventPageResponseSchema.parse(
      (await app.inject(`/tasks/${task.id}/events?limit=1`)).json(),
    );
    expect(page.events.map((event) => event.type)).toEqual(["task.created"]);
    expect(page.nextSequence).toBe(1);
    const next = EventPageResponseSchema.parse(
      (
        await app.inject(`/tasks/${task.id}/events?afterSequence=1&limit=1`)
      ).json(),
    );
    expect(next.events.map((event) => event.type)).toEqual([
      "task.cancel_requested",
    ]);
    expect(next.nextSequence).toBeNull();
  });

  it.each([
    "/tasks/bad",
    "/tasks/task_missing/events?limit=0",
    "/tasks/task_missing/events?limit=1001",
    "/tasks/task_missing/events?limit=1e2",
    "/tasks/task_missing/events?afterSequence=-1",
    "/tasks/task_missing/events?limit=1&limit=2",
    "/tasks/task_missing?unexpected=x",
  ])("rejects invalid request %s", async (url) => {
    const response = await fixture().inject(url);
    expect(response.statusCode).toBe(400);
    expect(ApiErrorResponseSchema.parse(response.json()).error.code).toBe(
      "invalid_input",
    );
  });

  it.each(["/tasks/task_missing", "/tasks/task_missing/events", "/unknown"])(
    "returns typed 404 for %s",
    async (url) => {
      const response = await fixture().inject(url);
      expect(response.statusCode).toBe(404);
      expect(ApiErrorResponseSchema.parse(response.json()).error.code).toBe(
        "not_found",
      );
    },
  );

  it("rejects injected policy, malformed JSON, large bodies, and unsupported media", async () => {
    const app = fixture();
    const invalid = await app.inject({
      method: "POST",
      url: "/tasks",
      payload: { objective: "x", repositoryRoot: "/repo", policy: {} },
    });
    expect(invalid.statusCode).toBe(400);
    const malformed = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: { "content-type": "application/json" },
      payload: "{",
    });
    expect(malformed.statusCode).toBe(400);
    const oversized = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ objective: "x".repeat(70_000) }),
    });
    expect(oversized.statusCode).toBe(413);
    const media = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: { "content-type": "application/xml" },
      payload: "<task/>",
    });
    expect(media.statusCode).toBe(415);
    for (const response of [invalid, malformed, oversized, media]) {
      expect(ApiErrorResponseSchema.parse(response.json()).error.code).toBe(
        "invalid_input",
      );
    }
  });

  it("validates cancellation bodies and reports missing and terminal tasks", async () => {
    const app = fixture();
    const bad = await app.inject({
      method: "POST",
      url: "/tasks/task_missing/cancel",
      payload: { force: true },
    });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({
      method: "POST",
      url: "/tasks/task_missing/cancel",
    });
    expect(missing.statusCode).toBe(404);
    const terminal = fixture({
      cancelTask: () =>
        Promise.reject(
          new FactoryError({
            code: "conflict",
            message: "Terminal task",
            retryable: false,
            details: null,
          }),
        ),
    });
    expect(
      (
        await terminal.inject({
          method: "POST",
          url: "/tasks/task_test/cancel",
          payload: {},
        })
      ).statusCode,
    ).toBe(409);
  });

  it("sanitizes unexpected failures and treats invalid output as server failure", async () => {
    for (const service of [
      {
        getTask: (): Promise<Task> =>
          Promise.reject(new Error("private credential")),
      },
      {
        getTask: (): Promise<Task> =>
          Promise.resolve({ ...task(), status: "completed" }),
      },
    ]) {
      const response = await fixture(service).inject("/tasks/task_test");
      expect(response.statusCode).toBe(500);
      expect(ApiErrorResponseSchema.parse(response.json()).error).toEqual({
        code: "internal_error",
        message: "Internal server error",
        retryable: false,
        details: null,
      });
      expect(response.body).not.toContain("private credential");
    }
  });

  it("binds a real listener only to IPv4 loopback and closes it", async () => {
    const app = fixture();
    const address = await listenApiServer(app, 0);
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(app.server.address()).toMatchObject({
      address: "127.0.0.1",
      family: "IPv4",
    });
    await app.close();
    expect(app.server.listening).toBe(false);
  });

  it("lists recent tasks with a bounded limit", async () => {
    const app = fixture();
    for (const objective of ["First task", "Second task"]) {
      await app.inject({
        method: "POST",
        url: "/tasks",
        payload: { objective, repositoryRoot: "/repo" },
      });
    }
    const listed = await app.inject("/tasks?limit=1");
    expect(listed.statusCode).toBe(200);
    const body = TaskListResponseSchema.parse(listed.json());
    expect(body.tasks).toHaveLength(1);
    await expect(app.inject("/tasks?limit=0")).resolves.toMatchObject({
      statusCode: 400,
    });
    await expect(app.inject("/tasks?limit=201")).resolves.toMatchObject({
      statusCode: 400,
    });
  });

  it("serves the local UI and repository options", async () => {
    const app = createApiServer(
      {
        createTask: () => Promise.reject(new Error("unused")),
        getTask: () => Promise.reject(new Error("unused")),
        listTasks: () => Promise.resolve([]),
        listEvents: () => Promise.reject(new Error("unused")),
        cancelTask: () => Promise.reject(new Error("unused")),
      },
      {
        repositories: () => [
          {
            root: "/repo",
            allowedTools: ["edit_file"],
            verificationCommands: ["test"],
          },
        ],
      },
    );
    apps.push(app);

    const page = await app.inject("/");
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-security-policy"]).toContain(
      "default-src 'none'",
    );
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain("Factory Dust");

    for (const path of ["/ui.js", "/ui.css"]) {
      const asset = await app.inject(path);
      expect(asset.statusCode).toBe(200);
      expect(asset.body.length).toBeGreaterThan(0);
    }

    const repositories = RepositoryListResponseSchema.parse(
      (await app.inject("/repositories")).json(),
    );
    expect(repositories.repositories).toEqual([
      {
        root: "/repo",
        allowedTools: ["edit_file"],
        verificationCommands: ["test"],
      },
    ]);
  });
});
