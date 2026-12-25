import { describe, expect, it } from "vitest";

import {
  createApiServer,
  listenApiServer,
} from "../../src/adapters/api/index.js";
import { TaskService } from "../../src/application/tasks/task-service.js";
import { runCli, type CliIO } from "../../src/cli/run.js";
import {
  ApiErrorResponseSchema,
  EventPageResponseSchema,
  TaskResponseSchema,
} from "../../src/contracts/http.js";
import { FakeClock, FakeIds, MemoryStore, task } from "../tasks/fakes.js";

function output(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (text) => {
      out.push(text);
    },
    stderr: (text) => {
      err.push(text);
    },
  };
}

describe("CLI", () => {
  it("submits, reads, paginates events, and cancels through a real HTTP listener", async () => {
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
    const app = createApiServer(service);
    try {
      const url = await listenApiServer(app, 0);
      const submitted = output();
      expect(
        await runCli(
          [
            "submit",
            "--repository",
            "/repo",
            "--objective",
            "Implement change",
            "--url",
            url,
          ],
          submitted,
        ),
      ).toBe(0);
      const created = TaskResponseSchema.parse(
        JSON.parse(submitted.out.join("")),
      );
      expect(created.status).toBe("queued");
      expect(created.baseRef).toBe("HEAD");
      for (const command of ["status", "cancel", "cancel"]) {
        const io = output();
        expect(await runCli([command, created.id, "--url", url], io)).toBe(0);
        const result = TaskResponseSchema.parse(JSON.parse(io.out.join("")));
        expect(result.id).toBe(created.id);
        if (command === "cancel")
          expect(result.cancellationRequestedAt).not.toBeNull();
        expect(io.err).toEqual([]);
      }
      const events = output();
      expect(
        await runCli(
          ["events", created.id, "--limit", "1", "--url", url],
          events,
        ),
      ).toBe(0);
      const page = EventPageResponseSchema.parse(
        JSON.parse(events.out.join("")),
      );
      expect(page.nextSequence).toBe(1);
      const next = output();
      expect(
        await runCli(
          ["events", created.id, "--after-sequence", "1", "--url", url],
          next,
        ),
      ).toBe(0);
      const second = EventPageResponseSchema.parse(
        JSON.parse(next.out.join("")),
      );
      expect(second.events.map((event) => event.type)).toEqual([
        "task.cancel_requested",
      ]);
      expect(second.nextSequence).toBeNull();
      const missing = output();
      expect(
        await runCli(["status", "task_missing", "--url", url], missing),
      ).toBe(1);
      expect(
        ApiErrorResponseSchema.parse(JSON.parse(missing.err.join(""))).error
          .code,
      ).toBe("not_found");
      expect(missing.out).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it.each([
    ["unknown"],
    ["submit"],
    ["status"],
    ["status", "bad"],
    ["status", "task_test", "extra"],
    ["cancel", "task_test", "--force"],
    ["events", "task_test", "--limit", "0"],
    ["events", "task_test", "--after-sequence", "-1"],
    ["events", "task_test", "--limit", "1", "--limit", "2"],
    ["status", "task_test", "--url", "http://example.com"],
    ["status", "task_test", "--url", "http://127.0.0.1:4040/path"],
  ])("rejects arguments before networking: %j", async (...args) => {
    let called = false;
    const fetcher: typeof fetch = () => {
      called = true;
      return Promise.reject(new Error("Unexpected fetch"));
    };
    const io = output();
    expect(await runCli(args, io, fetcher)).toBe(2);
    expect(called).toBe(false);
    expect(io.out).toEqual([]);
    expect(
      ApiErrorResponseSchema.parse(JSON.parse(io.err.join(""))).error.code,
    ).toBe("invalid_input");
  });

  it("prints help without accessing the API", async () => {
    const io = output();
    expect(
      await runCli(["--help"], io, () =>
        Promise.reject(new Error("Unexpected fetch")),
      ),
    ).toBe(0);
    expect(io.out.join("")).toContain("submit --repository");
    expect(io.err).toEqual([]);
  });

  it("rejects malformed JSON, invalid task data, and unexpected HTTP statuses", async () => {
    for (const response of [
      new Response("not json"),
      Response.json({ status: "completed" }),
      Response.json(task(), { status: 201 }),
      Response.json({ unexpected: true }, { status: 500 }),
    ]) {
      const io = output();
      expect(
        await runCli(["status", "task_test"], io, () =>
          Promise.resolve(response),
        ),
      ).toBe(1);
      expect(io.out).toEqual([]);
      expect(
        ApiErrorResponseSchema.parse(JSON.parse(io.err.join(""))).error.code,
      ).toBe("internal_error");
    }
  });

  it("bounds requests, refuses redirects, and does not retry a failed submission", async () => {
    let calls = 0;
    const fetcher: typeof fetch = (_input, options) => {
      calls += 1;
      expect(options?.method).toBe("POST");
      expect(options?.redirect).toBe("error");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return Promise.reject(
        new Error("connection failure with private details"),
      );
    };
    const io = output();
    expect(
      await runCli(
        ["submit", "--repository", "/repo", "--objective", "change"],
        io,
        fetcher,
      ),
    ).toBe(1);
    expect(calls).toBe(1);
    expect(io.err.join("")).not.toContain("private details");
  });

  it("reports a blocked task successfully without treating its state as a CLI failure", async () => {
    const io = output();
    expect(
      await runCli(["status", "task_test"], io, () =>
        Promise.resolve(Response.json(task({ status: "blocked" }))),
      ),
    ).toBe(0);
    expect(TaskResponseSchema.parse(JSON.parse(io.out.join(""))).status).toBe(
      "blocked",
    );
  });
});
