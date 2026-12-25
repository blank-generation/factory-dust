import {
  chmod,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AgentRunIdSchema,
  DEFAULT_TASK_BUDGETS,
  TaskIdSchema,
  TaskPolicySnapshotSchema,
  ToolNameSchema,
  WorkspaceSchema,
  type ModelToolCall,
  type TaskBudgets,
  type TaskPolicySnapshot,
  type ToolName,
} from "../../src/domain/index.js";
import { CentralToolRegistry } from "../../src/adapters/tools/index.js";
import type {
  ToolExecutionContext,
  VerificationRunner,
} from "../../src/ports/index.js";

const roots: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  return (await execa("git", args, { cwd })).stdout;
}

function policy(
  overrides: Partial<TaskPolicySnapshot> = {},
): TaskPolicySnapshot {
  return TaskPolicySnapshotSchema.parse({
    allowedTools: [
      "read_file",
      "write_file",
      "edit_file",
      "search_files",
      "run_verification",
      "git_diff",
    ],
    readablePaths: [
      "src",
      "test",
      "tracked.txt",
      "deleted.txt",
      "untracked.txt",
    ],
    writablePaths: ["src", "test"],
    deniedPaths: ["src/secret", ".env"],
    writableExtensions: [".ts", ".json"],
    verificationCommands: [
      {
        name: "test",
        executable: process.execPath,
        args: ["-e", "process.stdout.write('ok')"],
        timeoutMs: 1_000,
        inheritEnvironment: [],
        fixedEnvironment: {},
      },
    ],
    ...overrides,
  });
}

async function fixture(): Promise<{
  root: string;
  context: ToolExecutionContext;
}> {
  const root = await mkdtemp(join(tmpdir(), "factory-tools-test-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await mkdir(join(root, "test"));
  await writeFile(join(root, "src", "file.ts"), "export const value = 1;\n");
  await writeFile(join(root, "tracked.txt"), "before\n");
  await writeFile(join(root, "deleted.txt"), "delete me\n");
  await writeFile(join(root, ".env"), "SECRET=before\n");
  await git(root, ["init", "--initial-branch=main"]);
  await git(root, ["config", "user.name", "Factory Test"]);
  await git(root, ["config", "user.email", "factory@example.test"]);
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "initial"]);
  const baseSha = await git(root, ["rev-parse", "HEAD"]);
  const workspace = WorkspaceSchema.parse({
    repositoryRoot: root,
    worktreePath: root,
    branchName: "factory/task_tools",
    baseRef: "main",
    baseSha,
    preparedAt: "2026-09-27T00:00:00.000Z",
  });
  return {
    root,
    context: {
      signal: new AbortController().signal,
      taskId: TaskIdSchema.parse("task_tools"),
      agentRunId: AgentRunIdSchema.parse("run_tools"),
      workspace,
      allowedTools: new Set(policy().allowedTools),
    },
  };
}

function fakeVerificationRunner(): VerificationRunner {
  return { run: vi.fn() };
}

function registry(
  taskPolicy: TaskPolicySnapshot = policy(),
  budgets: TaskBudgets = DEFAULT_TASK_BUDGETS,
): CentralToolRegistry {
  return new CentralToolRegistry({
    policy: taskPolicy,
    budgets,
    verificationRunner: fakeVerificationRunner(),
    gitExecutable: "/usr/bin/git",
  });
}

function call(name: string, input: unknown): ModelToolCall {
  return {
    id: "call_1",
    name: ToolNameSchema.parse(name),
    argumentsJson: JSON.stringify(input),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("CentralToolRegistry path policy", () => {
  it.each(["../outside.ts", "/tmp/outside.ts", "src/../outside.ts"])(
    "rejects unsafe path %s",
    async (path) => {
      const { context } = await fixture();
      try {
        await registry().execute(call("read_file", { path }), context);
        expect.unreachable("unsafe path was accepted");
      } catch (error) {
        expect(typeof (error as { code?: unknown }).code).toBe("string");
        expect((error as { code: string }).code).toMatch(
          /invalid_input|policy_denied/,
        );
      }
    },
  );

  it("rejects symlink files, parents, and write destinations", async () => {
    const { root, context } = await fixture();
    await symlink(join(root, "tracked.txt"), join(root, "src", "link.ts"));
    await symlink(join(root, "src"), join(root, "test", "parent"));
    await symlink(
      join(root, "tracked.txt"),
      join(root, "src", "destination.ts"),
    );
    for (const [tool, path] of [
      ["read_file", "src/link.ts"],
      ["read_file", "test/parent/file.ts"],
      ["write_file", "src/destination.ts"],
    ] as const) {
      await expect(
        registry().execute(
          call(tool, tool === "write_file" ? { path, content: "x" } : { path }),
          context,
        ),
      ).rejects.toMatchObject({ code: "policy_denied" });
    }
  });

  it("rejects .git, denied prefixes, and disallowed extensions", async () => {
    const { root, context } = await fixture();
    await mkdir(join(root, "src", "secret"));
    await writeFile(join(root, "src", "secret", "value.ts"), "secret");
    for (const invocation of [
      call("read_file", { path: ".git/config" }),
      call("read_file", { path: "src/secret/value.ts" }),
      call("write_file", { path: "src/value.sh", content: "x" }),
    ]) {
      await expect(
        registry().execute(invocation, context),
      ).rejects.toMatchObject({
        code: "policy_denied",
      });
    }
  });

  it.each([
    ["src/secret", "src/Secret/value.ts"],
    ["src/secret", "SRC/SECRET/value.ts"],
    ["src/secret", "src/\u017fecret/value.ts"],
    ["src/caf\u00e9", "src/cafe\u0301/value.ts"],
  ])("denies %s when requested as %s", async (denied, path) => {
    const { context } = await fixture();
    const runtime = registry(
      policy({ deniedPaths: [denied], readablePaths: ["src", "SRC"] }),
    );
    await expect(
      runtime.execute(call("read_file", { path }), context),
    ).rejects.toMatchObject({
      code: "policy_denied",
      message: "Path is denied by task policy",
    });
  });

  it("omits denied paths from search arguments and Git diffs regardless of case", async () => {
    const { root, context } = await fixture();
    await mkdir(join(root, "src", "Secret"));
    await writeFile(join(root, "src", "Secret", "value.ts"), "hidden-old\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "secret"]);
    const baseSha = await git(root, ["rev-parse", "HEAD"]);
    await writeFile(join(root, "src", "Secret", "value.ts"), "hidden-new\n");
    const diff = await registry().execute(call("git_diff", {}), {
      ...context,
      workspace: { ...context.workspace, baseSha },
    });
    expect(JSON.stringify(diff.output)).not.toContain("hidden-");
    expect(diff.output).toMatchObject({
      omittedTracked: [{ paths: ["src/Secret/value.ts"] }],
    });

    const fakeSearch = join(root, "fake-rg");
    await writeFile(
      fakeSearch,
      `#!${process.execPath}\nprocess.stdout.write(process.argv.slice(2).join("\\n"));\n`,
    );
    await chmod(fakeSearch, 0o700);
    const search = await new CentralToolRegistry({
      policy: policy({ deniedPaths: ["src/[id]"] }),
      budgets: DEFAULT_TASK_BUDGETS,
      verificationRunner: fakeVerificationRunner(),
      searchExecutable: fakeSearch,
    }).execute(call("search_files", { pattern: "x", path: "src" }), context);
    expect((search.output as { matches: string }).matches).toContain(
      "--iglob\n!src/\\[id\\]\n--iglob\n!src/\\[id\\]/**",
    );
  });

  it("enforces read and write size limits and writes atomically", async () => {
    const { root, context } = await fixture();
    const limits = { ...DEFAULT_TASK_BUDGETS, maxFileBytes: 4 };
    await expect(
      registry(policy(), limits).execute(
        call("read_file", { path: "src/file.ts" }),
        context,
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });
    await expect(
      registry(policy(), limits).execute(
        call("write_file", { path: "src/new.ts", content: "12345" }),
        context,
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });

    await registry().execute(
      call("write_file", { path: "src/new.ts", content: "new\n" }),
      context,
    );
    expect(await readFile(join(root, "src", "new.ts"), "utf8")).toBe("new\n");
  });

  it("checks authorization before parsing arguments and rejects unknown tools", async () => {
    const { context } = await fixture();
    const deniedContext = { ...context, allowedTools: new Set<ToolName>() };
    await expect(
      registry().execute(
        { id: "call_1", name: "read_file", argumentsJson: "not json" },
        deniedContext,
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });
    await expect(
      registry().execute(
        { id: "call_1", name: "shell", argumentsJson: "{}" },
        { ...context, allowedTools: new Set([ToolNameSchema.parse("shell")]) },
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });
  });

  it("passes search patterns as inert argv and bounds output", async () => {
    const { root, context } = await fixture();
    const marker = join(root, "search-injected");
    const fakeSearch = join(root, "fake-rg");
    await writeFile(
      fakeSearch,
      `#!${process.execPath}\nprocess.stdout.write(process.argv.slice(2).join("\\n") + "x".repeat(100));\n`,
    );
    await chmod(fakeSearch, 0o700);
    const runtime = new CentralToolRegistry({
      policy: policy(),
      budgets: { ...DEFAULT_TASK_BUDGETS, maxOutputBytes: 32 },
      verificationRunner: fakeVerificationRunner(),
      searchExecutable: fakeSearch,
    });
    const result = await runtime.execute(
      call("search_files", { pattern: `;touch ${marker}`, path: "src" }),
      context,
    );
    expect(result.truncated).toBe(true);
    await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("edit_file", () => {
  it("replaces a unique string and optionally every occurrence", async () => {
    const { root, context } = await fixture();
    await writeFile(
      join(root, "src", "edit.ts"),
      "const a = 1;\nconst b = 1;\n",
    );

    const single = await registry().execute(
      call("edit_file", {
        path: "src/edit.ts",
        oldString: "const a = 1;",
        newString: "const a = 2;",
      }),
      context,
    );
    expect(single.output).toMatchObject({ replacements: 1 });
    expect(await readFile(join(root, "src", "edit.ts"), "utf8")).toBe(
      "const a = 2;\nconst b = 1;\n",
    );

    const all = await registry().execute(
      call("edit_file", {
        path: "src/edit.ts",
        oldString: "2;",
        newString: "9;",
        replaceAll: true,
      }),
      context,
    );
    expect(all.output).toMatchObject({ replacements: 1 });
    expect(await readFile(join(root, "src", "edit.ts"), "utf8")).toBe(
      "const a = 9;\nconst b = 1;\n",
    );
  });

  it.each([false, true])(
    "writes dollar sequences literally with replaceAll %s",
    async (replaceAll) => {
      const { root, context } = await fixture();
      const newString = "$$ $& $` $' $1";
      await writeFile(join(root, "src", "edit.ts"), "a OLD b\n");
      await registry().execute(
        call("edit_file", {
          path: "src/edit.ts",
          oldString: "OLD",
          newString,
          replaceAll,
        }),
        context,
      );
      expect(await readFile(join(root, "src", "edit.ts"), "utf8")).toBe(
        `a ${newString} b\n`,
      );
    },
  );

  it("rejects missing, non-unique, oversized, and disallowed edits", async () => {
    const { root, context } = await fixture();
    await writeFile(join(root, "src", "dup.ts"), "x\nx\n");
    await expect(
      registry().execute(
        call("edit_file", {
          path: "src/file.ts",
          oldString: "absent",
          newString: "x",
        }),
        context,
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      registry().execute(
        call("edit_file", {
          path: "src/dup.ts",
          oldString: "x",
          newString: "y",
        }),
        context,
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      registry(policy(), { ...DEFAULT_TASK_BUDGETS, maxFileBytes: 32 }).execute(
        call("edit_file", {
          path: "src/file.ts",
          oldString: "value",
          newString: "v".repeat(64),
        }),
        context,
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });
    await expect(
      registry().execute(
        call("edit_file", {
          path: "src/value.sh",
          oldString: "a",
          newString: "b",
        }),
        context,
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });
  });
});

describe("git_diff", () => {
  it("includes staged, unstaged, deleted, renamed, binary, and untracked changes", async () => {
    const { root, context } = await fixture();
    await writeFile(join(root, "tracked.txt"), "changed\n");
    await rm(join(root, "deleted.txt"));
    await rename(join(root, "src", "file.ts"), join(root, "src", "renamed.ts"));
    await git(root, ["add", "-A"]);
    await writeFile(join(root, "tracked.txt"), "changed again\n");
    await writeFile(join(root, ".env"), "SECRET=must-not-leak\n");
    await writeFile(join(root, "untracked.txt"), "untracked body\n");
    await writeFile(join(root, "src", "binary.ts"), Buffer.from([0, 1, 2]));
    await mkdir(join(root, "src", "secret"));
    await writeFile(join(root, "src", "secret", "token.ts"), "do-not-read\n");

    const result = await registry().execute(call("git_diff", {}), context);
    const output = result.output as {
      tracked: { content: string };
      omittedTracked: { paths: string[]; reason: string }[];
      untracked: {
        path: string;
        content: string | null;
        binary: boolean;
        sha256: string | null;
        omittedReason: string | null;
      }[];
    };
    expect(output.tracked.content).toContain("tracked.txt");
    expect(output.tracked.content).toContain("deleted.txt");
    expect(output.tracked.content).toContain("rename from src/file.ts");
    expect(output.tracked.content).toContain("rename to src/renamed.ts");
    expect(output.tracked.content).not.toContain("must-not-leak");
    expect(output.omittedTracked).toHaveLength(1);
    expect(output.omittedTracked[0]?.paths).toEqual([".env"]);
    expect(output.omittedTracked[0]?.reason).toBe("path_policy");
    expect(output.untracked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "untracked.txt",
          content: "untracked body\n",
        }),
        expect.objectContaining({
          path: "src/binary.ts",
          binary: true,
          content: null,
        }),
        expect.objectContaining({
          path: "src/secret/token.ts",
          content: null,
          sha256: null,
          omittedReason: "denied",
        }),
      ]),
    );
  });

  it("marks truncation explicitly and preserves a full-content hash", async () => {
    const { root, context } = await fixture();
    await writeFile(join(root, "tracked.txt"), "a".repeat(1_000));
    await writeFile(join(root, "untracked.txt"), "b".repeat(1_000));
    const result = await registry(policy(), {
      ...DEFAULT_TASK_BUDGETS,
      maxDiffBytes: 32,
    }).execute(call("git_diff", {}), context);
    const output = result.output as {
      tracked: { bytes: number; sha256: string; truncated: boolean };
      untracked: { sha256: string; truncated: boolean }[];
      truncated: boolean;
    };
    expect(result.truncated).toBe(true);
    expect(output.truncated).toBe(true);
    expect(output.tracked.truncated).toBe(true);
    expect(output.tracked.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(output.untracked[0]?.truncated).toBe(true);
    expect(output.untracked[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
