import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFactoryApplication,
  type FactoryApplication,
} from "../../src/bootstrap/factory.js";
import { FakeModelProvider } from "../../src/adapters/models/fake-model-provider.js";
import { loadFactoryConfig } from "../../src/config/index.js";
import {
  DEFAULT_TASK_BUDGETS,
  ModelResponseSchema,
  type ModelResponse,
} from "../../src/domain/index.js";
import { TaskResponseSchema } from "../../src/contracts/http.js";
import { openPersistenceDatabase } from "../../src/adapters/persistence/index.js";
import type { ModelProvider } from "../../src/ports/index.js";

const roots: string[] = [];
const apps: FactoryApplication[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const good = 'export const greeting: string = "Hello";\n';
const bad = 'export const greeting: string = "Wrong";\n';
const secret = "SEEDED_PRIVATE_VALUE_73cafe";
const plan = {
  summary: "Update greeting",
  steps: [
    {
      id: "edit",
      description: "Edit src/greeting.ts and run the configured test",
    },
  ],
  acceptanceCriteria: ["Greeting is Hello"],
};

function response(content: unknown): ModelResponse {
  return ModelResponseSchema.parse({
    providerRequestId: "fake",
    model: "fake",
    content: JSON.stringify(content),
    finishReason: "stop",
    toolCalls: [],
    usage: { inputTokens: 10, outputTokens: 20, reasoningTokens: 0 },
    raw: null,
  });
}

function write(content: string): ModelResponse {
  return ModelResponseSchema.parse({
    ...response(null),
    content: null,
    finishReason: "tool_calls",
    toolCalls: [
      {
        id: "write_call",
        name: "write_file",
        argumentsJson: JSON.stringify({ path: "src/greeting.ts", content }),
      },
    ],
  });
}

async function fixture(): Promise<{
  config: Awaited<ReturnType<typeof loadFactoryConfig>>;
  repository: string;
}> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "factory-acceptance-")),
  );
  roots.push(root);
  const repository = join(root, "repo");
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, "src/greeting.ts"), bad);
  await writeFile(join(repository, ".env"), secret);
  await writeFile(
    join(repository, "verify.mjs"),
    'import { greeting } from "./src/greeting.ts"; if(greeting !== "Hello") { console.error("greeting mismatch"); process.exit(1); }\n',
  );
  const git = async (args: string[]): Promise<void> => {
    await execa("git", args, { cwd: repository });
  };
  await git(["init", "--initial-branch=main"]);
  await git([
    "-c",
    "user.name=Factory Test",
    "-c",
    "user.email=factory@example.test",
    "add",
    ".",
  ]);
  await git([
    "-c",
    "user.name=Factory Test",
    "-c",
    "user.email=factory@example.test",
    "commit",
    "-m",
    "fixture",
  ]);
  const config = await loadFactoryConfig({
    cwd: root,
    env: {
      OPENAI_API_KEY: "fake",
      PLANNER_MODEL: "fake",
      REVIEWER_MODEL: "fake",
    },
    readFile: () =>
      Promise.resolve(
        JSON.stringify({
          version: 1,
          worktreeRoot: join(root, "worktrees"),
          defaultBudgets: { ...DEFAULT_TASK_BUDGETS, maxRevisions: 1 },
          repositories: [
            {
              root: repository,
              taskPolicy: {
                allowedTools: ["read_file", "write_file"],
                readablePaths: ["src", "verify.mjs"],
                writablePaths: ["src"],
                deniedPaths: [".env", ".git"],
                writableExtensions: [".ts"],
                verificationCommands: [
                  {
                    name: "test",
                    executable: process.execPath,
                    args: ["verify.mjs"],
                    timeoutMs: 10_000,
                    inheritEnvironment: [],
                    fixedEnvironment: {},
                  },
                ],
              },
            },
          ],
        }),
      ),
  });
  return { config, repository };
}

describe("Full-stack acceptance", () => {
  it.each([false, true])(
    "isolates edits and persists verified reviewed evidence (repair=%s)",
    async (repair) => {
      const { config, repository } = await fixture();
      const cloud = new FakeModelProvider([
        response(plan),
        response({ approved: true, issues: [], summary: "Accepted" }),
      ]);
      const worker = new FakeModelProvider(
        repair
          ? [
              write(bad),
              response({ summary: "First attempt" }),
              write(good),
              response({ summary: "Repaired" }),
            ]
          : [write(good), response({ summary: "Implemented" })],
      );
      const app = await createFactoryApplication(config, {
        frontier: cloud,
        local: worker,
      });
      apps.push(app);
      const submitted = await app.api.inject({
        method: "POST",
        url: "/tasks",
        payload: {
          objective: "Set greeting to Hello in src/greeting.ts",
          repositoryRoot: repository,
          baseRef: "main",
        },
      });
      expect(submitted.statusCode).toBe(201);
      const task = TaskResponseSchema.parse(submitted.json());
      await app.runner.drain();
      const finished = TaskResponseSchema.parse(
        (await app.api.inject(`/tasks/${task.id}`)).json(),
      );
      expect(finished.status).toBe("completed");
      expect(finished.revisionCount).toBe(repair ? 1 : 0);
      expect(finished.result?.verification.passed).toBe(true);
      expect(finished.workspace).not.toBeNull();
      expect(
        await readFile(
          join(finished.workspace?.worktreePath ?? "", "src/greeting.ts"),
          "utf8",
        ),
      ).toBe(good);
      expect(await readFile(join(repository, "src/greeting.ts"), "utf8")).toBe(
        bad,
      );
      expect(
        (await execa("git", ["status", "--porcelain"], { cwd: repository }))
          .stdout,
      ).toBe("");
      expect(JSON.stringify(cloud.requests)).not.toContain(secret);
      expect(cloud.requests).toHaveLength(2);
      const events = await app.events.listForTask(task.id, null, 1_000);
      expect(events.events.map((event) => event.sequence)).toEqual(
        events.events.map((_event, index) => index + 1),
      );
      expect(
        events.events.filter((event) => event.type === "tool.completed"),
      ).toHaveLength(repair ? 2 : 1);
      if (repair)
        expect(
          events.events.find(
            (event) => event.type === "tool.completed" && event.revision === 1,
          ),
        ).toBeDefined();
      await app.close();
      const db = openPersistenceDatabase(config.databasePath);
      try {
        const runs = db.sqlite
          .prepare("SELECT role, status, usage_json FROM agent_runs")
          .all();
        expect(runs).toHaveLength(repair ? 4 : 3);
        const serialized = JSON.stringify([
          runs,
          db.sqlite.prepare("SELECT * FROM tool_calls").all(),
          db.sqlite.prepare("SELECT * FROM verification_runs").all(),
          db.sqlite.prepare("SELECT * FROM tasks").all(),
          db.sqlite.prepare("SELECT * FROM task_events").all(),
        ]);
        expect(serialized).not.toContain(secret);
        expect(serialized).toContain("inputTokens");
      } finally {
        db.close();
      }
    },
  );

  it("shuts down active model work before closing persistence and preserves queued work", async () => {
    const { config, repository } = await fixture();
    let entered: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const stalled: ModelProvider = {
      generate: (_request, context) =>
        new Promise((_resolve, reject) => {
          entered();
          context.signal.addEventListener(
            "abort",
            () => {
              reject(new Error("aborted"));
            },
            { once: true },
          );
        }),
    };
    const app = await createFactoryApplication(config, {
      frontier: stalled,
      local: new FakeModelProvider([]),
    });
    apps.push(app);
    const first = await app.service.createTask({
      objective: "First",
      repositoryRoot: repository,
    });
    const running = app.runner.drain();
    await started;
    const second = await app.service.createTask({
      objective: "Second",
      repositoryRoot: repository,
    });
    await app.close();
    await running;
    const reopened = await createFactoryApplication(config, {
      frontier: stalled,
      local: new FakeModelProvider([]),
    });
    apps.push(reopened);
    expect((await reopened.tasks.findById(first.id))?.status).toBe("cancelled");
    expect((await reopened.tasks.findById(second.id))?.status).toBe("queued");
  });

  it.each(["reviewing", "executing"] as const)(
    "resumes a task interrupted while %s after a simulated crash",
    async (stage) => {
      const { config, repository } = await fixture();
      let entered: () => void = () => undefined;
      const hung = new Promise<void>((resolve) => {
        entered = resolve;
      });
      // A provider that serves scripted responses and then never settles,
      // ignoring abort, so the first process freezes mid-stage like a crash.
      const freezing = (responses: ModelResponse[]): ModelProvider => ({
        generate: () => {
          const next = responses.shift();
          if (next !== undefined) return Promise.resolve(next);
          entered();
          return new Promise<never>(() => undefined);
        },
      });
      const crashed = await createFactoryApplication(
        config,
        stage === "reviewing"
          ? {
              frontier: freezing([response(plan)]),
              local: freezing([write(good), response({ summary: "Done" })]),
            }
          : {
              frontier: freezing([response(plan)]),
              local: freezing([write(bad)]),
            },
      );
      const task = await crashed.service.createTask({
        objective: "Set greeting to Hello in src/greeting.ts",
        repositoryRoot: repository,
      });
      void crashed.runner.drain();
      await hung;
      expect((await crashed.tasks.findById(task.id))?.status).toBe(stage);

      const cloud = new FakeModelProvider([
        response({ approved: true, issues: [], summary: "Accepted" }),
      ]);
      const worker = new FakeModelProvider(
        stage === "reviewing"
          ? []
          : [write(good), response({ summary: "Implemented on resume" })],
      );
      const restarted = await createFactoryApplication(config, {
        frontier: cloud,
        local: worker,
      });
      apps.push(restarted);
      const resumedEvents = await restarted.events.listForTask(
        task.id,
        null,
        1_000,
      );
      expect(resumedEvents.events.at(-1)).toMatchObject({
        type: "task.resumed",
        payload: { status: stage, attempt: 1, interruptedAgentRuns: 1 },
      });

      await restarted.runner.drain();

      const finished = await restarted.tasks.findById(task.id);
      expect(finished?.status).toBe("completed");
      expect(finished?.revisionCount).toBe(0);
      expect(finished?.result?.workerSummary).toBe(
        stage === "reviewing" ? "Done" : "Implemented on resume",
      );
      expect(
        await readFile(
          join(finished?.workspace?.worktreePath ?? "", "src/greeting.ts"),
          "utf8",
        ),
      ).toBe(good);
      expect(cloud.requests).toHaveLength(1);
      expect(worker.requests).toHaveLength(stage === "reviewing" ? 0 : 2);
      await restarted.close();
      const db = openPersistenceDatabase(config.databasePath);
      try {
        expect(
          db.sqlite
            .prepare(
              "SELECT role, status FROM agent_runs ORDER BY started_at, rowid",
            )
            .all(),
        ).toEqual(
          stage === "reviewing"
            ? [
                { role: "planner", status: "completed" },
                { role: "worker", status: "completed" },
                { role: "reviewer", status: "failed" },
                { role: "reviewer", status: "completed" },
              ]
            : [
                { role: "planner", status: "completed" },
                { role: "worker", status: "failed" },
                { role: "worker", status: "completed" },
                { role: "reviewer", status: "completed" },
              ],
        );
      } finally {
        db.close();
      }
    },
  );
});
