import { describe, expect, it, vi } from "vitest";

import { FactoryError } from "../../src/domain/index.js";
import {
  findRepositoryPolicy,
  loadFactoryConfig,
  type LoadFactoryConfigOptions,
} from "../../src/config/index.js";

function validEnvironment(): Record<string, string> {
  return {
    FACTORY_HOST: "127.0.0.1",
    FACTORY_PORT: "4040",
    DATABASE_PATH: "./data/factory.db",
    FACTORY_POLICY_FILE: "./config/factory.policy.json",
    LOCAL_MODEL_BASE_URL: "http://127.0.0.1:1234/v1",
    LOCAL_MODEL_API_KEY: "local",
    LOCAL_WORKER_MODEL: "qwen3.5-4b",
    OPENAI_BASE_URL: "https://api.openai.com/v1",
    OPENAI_API_KEY: "test-openai-key",
    PLANNER_MODEL: "planner-model",
    REVIEWER_MODEL: "reviewer-model",
  };
}

function validTaskPolicy(): Record<string, unknown> {
  return {
    allowedTools: [
      "read_file",
      "write_file",
      "search_files",
      "run_verification",
      "git_diff",
    ],
    readablePaths: ["src", "test"],
    writablePaths: ["src", "test"],
    deniedPaths: [".env", ".git", "secrets"],
    writableExtensions: [".ts", ".json"],
    verificationCommands: [
      {
        name: "check",
        executable: "pnpm",
        args: ["check"],
        timeoutMs: 120_000,
        inheritEnvironment: ["HOME", "PATH", "TMPDIR"],
        fixedEnvironment: { CI: "1" },
      },
    ],
  };
}

function validPolicy(): Record<string, unknown> {
  return {
    version: 1,
    worktreeRoot: "/factory/worktrees",
    repositories: [
      {
        root: "/repositories/example",
        taskPolicy: validTaskPolicy(),
      },
    ],
  };
}

function options(
  overrides: Partial<LoadFactoryConfigOptions> = {},
  policy: unknown = validPolicy(),
): LoadFactoryConfigOptions {
  return {
    env: validEnvironment(),
    cwd: "/factory",
    readFile: vi.fn(() => Promise.resolve(JSON.stringify(policy))),
    ...overrides,
  };
}

describe("Factory Dust configuration", () => {
  it("loads environment settings and operator policy", async () => {
    const readFile = vi.fn(() =>
      Promise.resolve(JSON.stringify(validPolicy())),
    );
    const config = await loadFactoryConfig(options({ readFile }));

    expect(readFile).toHaveBeenCalledWith(
      "/factory/config/factory.policy.json",
    );
    expect(config.databasePath).toBe("/factory/data/factory.db");
    expect(config.server).toEqual({ host: "127.0.0.1", port: 4_040 });
    expect(config.defaultBudgets.maxRevisions).toBe(3);
    expect(config.roles.worker).toEqual({
      provider: "local",
      model: "qwen3.5-4b",
    });
    expect(config.repositories[0]?.taskPolicy.allowedTools).not.toContain(
      "shell",
    );
  });

  it("defaults, accepts, and bounds the crash-resume attempt policy", async () => {
    expect((await loadFactoryConfig(options())).recovery).toEqual({
      maxResumeAttempts: 1,
    });
    expect(
      (
        await loadFactoryConfig(
          options({}, { ...validPolicy(), recovery: { maxResumeAttempts: 0 } }),
        )
      ).recovery.maxResumeAttempts,
    ).toBe(0);
    for (const recovery of [{ maxResumeAttempts: 6 }, { extra: true }]) {
      await expect(
        loadFactoryConfig(options({}, { ...validPolicy(), recovery })),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
  });

  it("finds only an explicitly configured repository", async () => {
    const config = await loadFactoryConfig(options());

    expect(
      findRepositoryPolicy(config, "/repositories/other/../example")?.root,
    ).toBe("/repositories/example");
    expect(
      findRepositoryPolicy(config, "/repositories/not-allowed"),
    ).toBeNull();
  });

  it("rejects a non-loopback server bind before reading policy", async () => {
    const readFile = vi.fn(() =>
      Promise.resolve(JSON.stringify(validPolicy())),
    );

    await expect(
      loadFactoryConfig(
        options({
          env: { ...validEnvironment(), FACTORY_HOST: "0.0.0.0" },
          readFile,
        }),
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("rejects a remote local-model endpoint", async () => {
    await expect(
      loadFactoryConfig(
        options({
          env: {
            ...validEnvironment(),
            LOCAL_MODEL_BASE_URL: "https://models.example.com/v1",
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("requires frontier credentials and role models", async () => {
    const env = validEnvironment();
    delete env.OPENAI_API_KEY;

    await expect(loadFactoryConfig(options({ env }))).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("defaults the frontier provider to an OpenAI capability profile", async () => {
    const config = await loadFactoryConfig(options());

    expect(config.roles.planner.provider).toBe("frontier");
    expect(config.providers.frontier).toMatchObject({
      baseUrl: "https://api.openai.com/v1",
      capabilities: {
        structuredOutput: "json_schema",
        reasoningEffort: true,
        maxTokensField: "max_completion_tokens",
      },
    });
  });

  it("applies a DeepSeek preset and capability overrides", async () => {
    const env = validEnvironment();
    delete env.OPENAI_BASE_URL;
    delete env.OPENAI_API_KEY;
    const config = await loadFactoryConfig(
      options({
        env: {
          ...env,
          FRONTIER_PROVIDER: "deepseek",
          FRONTIER_API_KEY: "deepseek-key",
          FRONTIER_REASONING_EFFORT: "true",
        },
      }),
    );

    expect(config.providers.frontier).toMatchObject({
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "deepseek-key",
      capabilities: {
        structuredOutput: "json_object",
        reasoningEffort: true,
        maxTokensField: "max_tokens",
      },
    });
  });

  it("requires a base URL for a custom frontier provider", async () => {
    const env = validEnvironment();
    delete env.OPENAI_BASE_URL;
    delete env.OPENAI_API_KEY;

    await expect(
      loadFactoryConfig(
        options({
          env: { ...env, FRONTIER_PROVIDER: "custom", FRONTIER_API_KEY: "key" },
        }),
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("rejects duplicate normalized repository roots", async () => {
    const policy = validPolicy();
    policy.repositories = [
      ...(policy.repositories as Record<string, unknown>[]),
      {
        root: "/repositories/other/../example",
        taskPolicy: validTaskPolicy(),
      },
    ];

    await expect(loadFactoryConfig(options({}, policy))).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("rejects path traversal and duplicate command names", async () => {
    const taskPolicy = validTaskPolicy();
    taskPolicy.writablePaths = ["src/../secrets"];
    taskPolicy.verificationCommands = [
      ...(taskPolicy.verificationCommands as Record<string, unknown>[]),
      {
        name: "check",
        executable: "pnpm",
        args: ["test"],
        timeoutMs: 120_000,
        inheritEnvironment: ["PATH"],
        fixedEnvironment: {},
      },
    ];

    await expect(
      loadFactoryConfig(
        options(
          {},
          {
            ...validPolicy(),
            repositories: [{ root: "/repositories/example", taskPolicy }],
          },
        ),
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("rejects shell-like executable strings", async () => {
    const taskPolicy = validTaskPolicy();
    taskPolicy.verificationCommands = [
      {
        name: "check",
        executable: "pnpm test && rm -rf /",
        args: [],
        timeoutMs: 120_000,
        inheritEnvironment: ["PATH"],
        fixedEnvironment: {},
      },
    ];

    await expect(
      loadFactoryConfig(
        options(
          {},
          {
            ...validPolicy(),
            repositories: [{ root: "/repositories/example", taskPolicy }],
          },
        ),
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("returns typed errors for unreadable and malformed policy files", async () => {
    await expect(
      loadFactoryConfig(
        options({
          readFile: vi.fn(() => Promise.reject(new Error("not found"))),
        }),
      ),
    ).rejects.toBeInstanceOf(FactoryError);

    await expect(
      loadFactoryConfig(
        options({ readFile: vi.fn(() => Promise.resolve("{not-json")) }),
      ),
    ).rejects.toThrow("not valid JSON");
  });
});
