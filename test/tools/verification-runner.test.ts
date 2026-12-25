import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_TASK_BUDGETS,
  TaskIdSchema,
  TaskPolicySnapshotSchema,
  WorkspaceSchema,
  WorkspaceSnapshotSchema,
  type TaskPolicySnapshot,
  type VerificationCommandPolicy,
} from "../../src/domain/index.js";
import { ConstrainedVerificationRunner } from "../../src/adapters/tools/index.js";
import type { VerificationInput } from "../../src/ports/index.js";

const roots: string[] = [];

async function setup(commands: unknown[]): Promise<{
  root: string;
  policy: TaskPolicySnapshot;
  input: VerificationInput;
}> {
  const root = await mkdtemp(join(tmpdir(), "factory-verification-test-"));
  roots.push(root);
  const policy = TaskPolicySnapshotSchema.parse({
    allowedTools: ["run_verification"],
    readablePaths: ["src"],
    writablePaths: ["src"],
    deniedPaths: [],
    writableExtensions: [".ts"],
    verificationCommands: commands,
  });
  const workspace = WorkspaceSchema.parse({
    repositoryRoot: root,
    worktreePath: root,
    branchName: "factory/task_verify",
    baseRef: "main",
    baseSha: "a".repeat(40),
    preparedAt: "2026-09-27T00:00:00.000Z",
  });
  return {
    root,
    policy,
    input: {
      taskId: TaskIdSchema.parse("task_verify"),
      workspace,
      snapshot: WorkspaceSnapshotSchema.parse({
        hash: "b".repeat(64),
        capturedAt: "2026-09-27T00:00:00.000Z",
      }),
      commandNames: ["test"],
    },
  };
}

function command(
  script: string,
  overrides: Partial<VerificationCommandPolicy> = {},
): VerificationCommandPolicy {
  return {
    name: "test",
    executable: process.execPath,
    args: ["-e", script],
    timeoutMs: 1_000,
    inheritEnvironment: [],
    fixedEnvironment: {},
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("ConstrainedVerificationRunner", () => {
  it("keeps shell metacharacters inert and strips the ambient environment", async () => {
    const marker = join(tmpdir(), `factory-shell-marker-${String(Date.now())}`);
    const fixture = await setup([
      command(
        "process.stdout.write(JSON.stringify({argv:process.argv.slice(1), secret:process.env.SECRET, fixed:process.env.FIXED}))",
        {
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({argv:process.argv.slice(1),secret:process.env.SECRET,fixed:process.env.FIXED}))",
            `;touch ${marker}`,
          ],
          fixedEnvironment: { FIXED: "yes" },
        },
      ),
    ]);
    const runner = new ConstrainedVerificationRunner({
      policy: fixture.policy,
      budgets: DEFAULT_TASK_BUDGETS,
      environment: { SECRET: "must-not-leak" },
      verificationRunId: () => "verification_test",
    });
    const result = await runner.run(fixture.input, {
      signal: new AbortController().signal,
    });
    expect(JSON.parse(result.commands[0]?.stdout ?? "{}")).toEqual({
      argv: [`;touch ${marker}`],
      fixed: "yes",
    });
  });

  it("rejects unknown commands before execution", async () => {
    const fixture = await setup([command("process.stdout.write('ran')")]);
    const runner = new ConstrainedVerificationRunner({
      policy: fixture.policy,
      budgets: DEFAULT_TASK_BUDGETS,
    });
    await expect(
      runner.run(
        { ...fixture.input, commandNames: ["unknown"] },
        { signal: new AbortController().signal },
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });
  });

  it("times out and bounds stdout and stderr", async () => {
    const fixture = await setup([
      command(
        "process.stdout.write('x'.repeat(100));process.stderr.write('y'.repeat(100));setInterval(()=>{},100)",
      ),
    ]);
    const runner = new ConstrainedVerificationRunner({
      policy: fixture.policy,
      budgets: {
        ...DEFAULT_TASK_BUDGETS,
        maxOutputBytes: 8,
        toolTimeoutMs: 1_000,
      },
      verificationRunId: () => "verification_timeout",
    });
    const result = await runner.run(fixture.input, {
      signal: new AbortController().signal,
    });
    expect(result.commands[0]).toMatchObject({
      timedOut: true,
      stdout: "xxxxxxxx",
      stderr: "yyyyyyyy",
      stdoutTruncated: true,
      stderrTruncated: true,
    });
  });

  it("propagates cancellation", async () => {
    const fixture = await setup([command("setInterval(()=>{},100)")]);
    const runner = new ConstrainedVerificationRunner({
      policy: fixture.policy,
      budgets: DEFAULT_TASK_BUDGETS,
    });
    const controller = new AbortController();
    const pending = runner.run(fixture.input, { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 50);
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });
});
