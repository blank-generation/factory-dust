import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_TASK_BUDGETS,
  FactoryError,
  TaskIdSchema,
  type TaskBudgets,
  type Workspace,
} from "../../src/domain/index.js";
import { GitWorkspaceManager } from "../../src/adapters/workspace/git-workspace-manager.js";

const context = (): { signal: AbortSignal } => ({
  signal: new AbortController().signal,
});
const temporaryRoots: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  return (await execa("git", args, { cwd })).stdout;
}

function hashPart(
  hash: ReturnType<typeof createHash>,
  label: string,
  value: Uint8Array,
): void {
  const labelBytes = Buffer.from(label, "utf8");
  const lengths = Buffer.allocUnsafe(12);
  lengths.writeUInt32BE(labelBytes.length, 0);
  lengths.writeBigUInt64BE(BigInt(value.length), 4);
  hash.update(lengths);
  hash.update(labelBytes);
  hash.update(value);
}

async function legacySnapshotHash(workspace: Workspace): Promise<string> {
  const hash = createHash("sha256");
  hashPart(hash, "format", Buffer.from("factory-workspace-snapshot-v1"));
  hashPart(hash, "base", Buffer.from(workspace.baseSha, "ascii"));
  const commands: readonly (readonly [string, string[]])[] = [
    ["status", ["status", "--porcelain=v2", "-z", "--untracked-files=all"]],
    [
      "staged",
      ["diff", "--cached", "--binary", "--full-index", workspace.baseSha, "--"],
    ],
    ["unstaged", ["diff", "--binary", "--full-index", "--"]],
  ];
  for (const [label, args] of commands) {
    const result = await execa("git", args, {
      cwd: workspace.worktreePath,
      encoding: "buffer",
      stripFinalNewline: false,
    });
    hashPart(hash, label, result.stdout);
  }
  const untracked = await execa(
    "git",
    ["ls-files", "--others", "--exclude-standard", "-z", "--"],
    {
      cwd: workspace.worktreePath,
      encoding: "buffer",
      stripFinalNewline: false,
    },
  );
  const paths = Buffer.from(untracked.stdout)
    .subarray(
      0,
      untracked.stdout.length === 0 ? 0 : untracked.stdout.length - 1,
    )
    .toString("utf8")
    .split("\0")
    .filter((path) => path.length > 0)
    .sort((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    );
  for (const path of paths) {
    const absolutePath = resolve(workspace.worktreePath, path);
    const metadata = await lstat(absolutePath);
    hashPart(hash, "untracked-path", Buffer.from(path));
    hashPart(
      hash,
      "untracked-mode",
      Buffer.from(
        (metadata.mode & 0o7777).toString(8).padStart(4, "0"),
        "ascii",
      ),
    );
    if (metadata.isSymbolicLink()) {
      hashPart(hash, "untracked-type", Buffer.from("symlink"));
      hashPart(
        hash,
        "untracked-content",
        Buffer.from(await readlink(absolutePath)),
      );
    } else {
      hashPart(hash, "untracked-type", Buffer.from("file"));
      hashPart(hash, "untracked-content", await readFile(absolutePath));
    }
  }
  return hash.digest("hex");
}

async function createRepository(): Promise<{
  root: string;
  worktrees: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "factory-workspace-test-"));
  temporaryRoots.push(root);
  const repository = join(root, "repository");
  const worktrees = join(root, "worktrees");
  await mkdir(repository);
  await git(repository, ["init", "--initial-branch=main"]);
  await git(repository, ["config", "user.name", "Factory Test"]);
  await git(repository, ["config", "user.email", "factory@example.test"]);
  await writeFile(join(repository, "tracked.txt"), "initial\n");
  await git(repository, ["add", "tracked.txt"]);
  await git(repository, ["commit", "-m", "initial"]);
  return { root: repository, worktrees };
}

function taskId(value: string): ReturnType<typeof TaskIdSchema.parse> {
  return TaskIdSchema.parse(value);
}

function budgets(overrides: Partial<TaskBudgets> = {}): TaskBudgets {
  return { ...DEFAULT_TASK_BUDGETS, ...overrides };
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("GitWorkspaceManager", () => {
  it("prepares and removes an isolated worktree at the supplied SHA", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees, {
      now: () => "2026-09-27T00:00:00.000Z",
    });
    const sourceHead = await git(fixture.root, ["rev-parse", "HEAD"]);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );

    const workspace = await manager.prepare(
      {
        taskId: taskId("task_valid"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );

    expect(workspace).toMatchObject({
      branchName: "factory/task_valid",
      baseSha: sourceHead,
      preparedAt: "2026-09-27T00:00:00.000Z",
    });
    expect(await git(workspace.worktreePath, ["rev-parse", "HEAD"])).toBe(
      baseSha,
    );
    expect(await git(fixture.root, ["rev-parse", "HEAD"])).toBe(sourceHead);
    expect(await git(fixture.root, ["status", "--porcelain"])).toBe("");

    await writeFile(
      join(workspace.worktreePath, "result.txt"),
      "task result\n",
    );
    await manager.remove(workspace, context());
    await expect(
      git(workspace.worktreePath, ["status", "--porcelain"]),
    ).rejects.toThrow();
    expect(await git(fixture.root, ["status", "--porcelain"])).toBe("");
  });

  it("rejects tracked and untracked dirt in the source repository", async () => {
    const tracked = await createRepository();
    await writeFile(join(tracked.root, "tracked.txt"), "changed\n");
    await expect(
      new GitWorkspaceManager(tracked.worktrees).resolveBaseSha(
        tracked.root,
        "main",
        context(),
      ),
    ).rejects.toMatchObject({ code: "workspace_error" });

    const untracked = await createRepository();
    await writeFile(join(untracked.root, "untracked.txt"), "new\n");
    await expect(
      new GitWorkspaceManager(untracked.worktrees).resolveBaseSha(
        untracked.root,
        "main",
        context(),
      ),
    ).rejects.toMatchObject({ code: "workspace_error" });
  });

  it("rejects non-repositories and bare repositories", async () => {
    const root = await mkdtemp(join(tmpdir(), "factory-workspace-invalid-"));
    temporaryRoots.push(root);
    const plain = join(root, "plain");
    const bare = join(root, "bare.git");
    await mkdir(plain);
    await mkdir(bare);
    await git(bare, ["init", "--bare"]);
    const manager = new GitWorkspaceManager(join(root, "worktrees"));

    for (const repository of [plain, bare]) {
      await expect(
        manager.resolveBaseSha(repository, "HEAD", context()),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof FactoryError && error.code === "workspace_error",
      );
    }
  });

  it("returns a typed not-found error for a missing ref", async () => {
    const fixture = await createRepository();
    await expect(
      new GitWorkspaceManager(fixture.worktrees).resolveBaseSha(
        fixture.root,
        "missing-ref",
        context(),
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("rejects a supplied SHA that differs from the captured ref without resolving it again", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    await writeFile(join(fixture.root, "second.txt"), "second\n");
    await git(fixture.root, ["add", "second.txt"]);
    await git(fixture.root, ["commit", "-m", "second"]);
    const otherSha = await git(fixture.root, ["rev-parse", "HEAD"]);

    await expect(
      manager.prepare(
        {
          taskId: taskId("task_mismatch"),
          repositoryRoot: fixture.root,
          baseRef: "main",
          baseSha: otherSha,
        },
        context(),
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(otherSha).not.toBe(baseSha);
  });

  it("uses the captured SHA when the base ref advances before preparation", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    await writeFile(join(fixture.root, "later.txt"), "later\n");
    await git(fixture.root, ["add", "later.txt"]);
    await git(fixture.root, ["commit", "-m", "later"]);

    const workspace = await manager.prepare(
      {
        taskId: taskId("task_captured"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );

    expect(await git(workspace.worktreePath, ["rev-parse", "HEAD"])).toBe(
      baseSha,
    );
    expect(await git(fixture.root, ["rev-parse", "HEAD"])).not.toBe(baseSha);
  });

  it("detects branch and path collisions", async () => {
    const branchFixture = await createRepository();
    const branchManager = new GitWorkspaceManager(branchFixture.worktrees);
    const branchSha = await branchManager.resolveBaseSha(
      branchFixture.root,
      "main",
      context(),
    );
    await git(branchFixture.root, ["branch", "factory/task_branch", branchSha]);
    await expect(
      branchManager.prepare(
        {
          taskId: taskId("task_branch"),
          repositoryRoot: branchFixture.root,
          baseRef: "main",
          baseSha: branchSha,
        },
        context(),
      ),
    ).rejects.toMatchObject({ code: "conflict" });

    const pathFixture = await createRepository();
    const pathManager = new GitWorkspaceManager(pathFixture.worktrees);
    const pathSha = await pathManager.resolveBaseSha(
      pathFixture.root,
      "main",
      context(),
    );
    await mkdir(join(pathFixture.worktrees, "task_path"), { recursive: true });
    await expect(
      pathManager.prepare(
        {
          taskId: taskId("task_path"),
          repositoryRoot: pathFixture.root,
          baseRef: "main",
          baseSha: pathSha,
        },
        context(),
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("rejects a worktree root that resolves through a symlink", async () => {
    const fixture = await createRepository();
    await symlink(fixture.root, fixture.worktrees);
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );

    await expect(
      manager.prepare(
        {
          taskId: taskId("task_symlink_root"),
          repositoryRoot: fixture.root,
          baseRef: "main",
          baseSha,
        },
        context(),
      ),
    ).rejects.toMatchObject({ code: "policy_denied" });
  });

  it("includes untracked file content in deterministic snapshots", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees, {
      now: () => "2026-09-27T00:00:00.000Z",
    });
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    const workspace = await manager.prepare(
      {
        taskId: taskId("task_snapshot"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );

    const initial = await manager.captureSnapshot(
      workspace,
      budgets(),
      context(),
    );
    await writeFile(join(workspace.worktreePath, "untracked.txt"), "one\n");
    const legacyHash = await legacySnapshotHash(workspace);
    const first = await manager.captureSnapshot(
      workspace,
      budgets(),
      context(),
    );
    const repeated = await manager.captureSnapshot(
      workspace,
      budgets(),
      context(),
    );
    await writeFile(join(workspace.worktreePath, "untracked.txt"), "two\n");
    const second = await manager.captureSnapshot(
      workspace,
      budgets(),
      context(),
    );

    expect(first.hash).toBe(legacyHash);
    expect(first.hash).toBe(repeated.hash);
    expect(first.hash).not.toBe(initial.hash);
    expect(second.hash).not.toBe(first.hash);
  });

  it("distinguishes staged and unstaged tracked states", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    const workspace = await manager.prepare(
      {
        taskId: taskId("task_staging"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );
    await writeFile(join(workspace.worktreePath, "tracked.txt"), "changed\n");

    const unstaged = await manager.captureSnapshot(
      workspace,
      budgets(),
      context(),
    );
    await git(workspace.worktreePath, ["add", "tracked.txt"]);
    const staged = await manager.captureSnapshot(
      workspace,
      budgets(),
      context(),
    );

    expect(staged.hash).not.toBe(unstaged.hash);
  });

  it("rejects an untracked file above the task file limit", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    const workspace = await manager.prepare(
      {
        taskId: taskId("task_large_file"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );
    await writeFile(join(workspace.worktreePath, "large.txt"), "x".repeat(65));

    await expect(
      manager.captureSnapshot(
        workspace,
        budgets({ maxFileBytes: 64 }),
        context(),
      ),
    ).rejects.toMatchObject({ code: "budget_exhausted" });
  });

  it("rejects aggregate snapshot content above the task byte limit", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    const workspace = await manager.prepare(
      {
        taskId: taskId("task_large_snapshot"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );
    for (let index = 0; index < 10; index += 1) {
      await writeFile(
        join(workspace.worktreePath, `file-${String(index)}.txt`),
        "x".repeat(100),
      );
    }

    await expect(
      manager.captureSnapshot(
        workspace,
        budgets({
          maxFileBytes: 100,
          maxOutputBytes: 1_000,
          maxDiffBytes: 100,
        }),
        context(),
      ),
    ).rejects.toMatchObject({ code: "budget_exhausted" });
  });

  it("rejects Git snapshot output above its task limit", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    const workspace = await manager.prepare(
      {
        taskId: taskId("task_large_diff"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );
    await writeFile(
      join(workspace.worktreePath, "tracked.txt"),
      `${"changed".repeat(100)}\n`,
    );

    await expect(
      manager.captureSnapshot(
        workspace,
        budgets({ maxDiffBytes: 128 }),
        context(),
      ),
    ).rejects.toMatchObject({ code: "budget_exhausted" });
  });

  it("refuses to remove a path not matching the managed workspace identity", async () => {
    const fixture = await createRepository();
    const manager = new GitWorkspaceManager(fixture.worktrees);
    const baseSha = await manager.resolveBaseSha(
      fixture.root,
      "main",
      context(),
    );
    const workspace = await manager.prepare(
      {
        taskId: taskId("task_remove"),
        repositoryRoot: fixture.root,
        baseRef: "main",
        baseSha,
      },
      context(),
    );

    await expect(
      manager.remove({ ...workspace, worktreePath: fixture.root }, context()),
    ).rejects.toBeInstanceOf(FactoryError);
    expect(await git(fixture.root, ["rev-parse", "HEAD"])).toBe(baseSha);
  });

  it("maps an aborted operation to a typed cancellation error", async () => {
    const fixture = await createRepository();
    const controller = new AbortController();
    controller.abort();
    await expect(
      new GitWorkspaceManager(fixture.worktrees).resolveBaseSha(
        fixture.root,
        "main",
        {
          signal: controller.signal,
        },
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
  });
});
