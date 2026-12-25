import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { execa } from "execa";
import { z } from "zod";

import {
  FactoryError,
  GitObjectIdSchema,
  TaskBudgetsSchema,
  TaskIdSchema,
  WorkspaceSchema,
  WorkspaceSnapshotSchema,
  type GitObjectId,
  type JsonValue,
  type TaskBudgets,
  type Workspace,
  type WorkspaceSnapshot,
} from "../../domain/index.js";
import type {
  OperationContext,
  PrepareWorkspaceInput,
  WorkspaceManager,
} from "../../ports/index.js";

const RepositoryInputSchema = z
  .object({
    repositoryRoot: z.string().min(1).max(4_096).refine(isAbsolute),
    baseRef: z
      .string()
      .min(1)
      .max(1_024)
      .refine((value) => !value.includes("\0")),
  })
  .strict();

const PrepareInputSchema = z
  .object({
    taskId: TaskIdSchema,
    repositoryRoot: z.string().min(1).max(4_096).refine(isAbsolute),
    baseRef: z
      .string()
      .min(1)
      .max(1_024)
      .refine((value) => !value.includes("\0")),
    baseSha: GitObjectIdSchema,
  })
  .strict();

interface GitResult {
  exitCode: number;
  isMaxBuffer: boolean;
  stdout: Uint8Array;
  stderr: Uint8Array;
}

export interface GitWorkspaceManagerOptions {
  now?: () => string;
}

function factoryError(
  code:
    | "cancelled"
    | "budget_exhausted"
    | "conflict"
    | "invalid_input"
    | "not_found"
    | "policy_denied"
    | "workspace_error",
  message: string,
  details: JsonValue = null,
  cause?: unknown,
): FactoryError {
  return new FactoryError(
    { code, message, retryable: false, details },
    cause === undefined ? undefined : { cause },
  );
}

function parseInput<T>(
  schema: z.ZodType<T>,
  value: unknown,
  message: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw factoryError(
      "invalid_input",
      message,
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

function text(value: Uint8Array): string {
  return Buffer.from(value).toString("utf8").trim();
}

function isWithin(parent: string, candidate: string): boolean {
  const pathFromParent = relative(parent, candidate);
  return (
    pathFromParent === "" ||
    (!pathFromParent.startsWith(`..${sep}`) &&
      pathFromParent !== ".." &&
      !isAbsolute(pathFromParent))
  );
}

export class GitWorkspaceManager implements WorkspaceManager {
  #worktreeRoot: string;
  readonly #now: () => string;
  readonly #resolvedShas = new Map<string, GitObjectId>();

  constructor(worktreeRoot: string, options: GitWorkspaceManagerOptions = {}) {
    if (!isAbsolute(worktreeRoot)) {
      throw factoryError(
        "invalid_input",
        "Worktree root must be an absolute path",
        {
          worktreeRoot,
        },
      );
    }
    this.#worktreeRoot = resolve(worktreeRoot);
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async resolveBaseSha(
    repositoryRoot: string,
    baseRef: string,
    context: OperationContext,
  ): Promise<GitObjectId> {
    const input = parseInput(
      RepositoryInputSchema,
      { repositoryRoot, baseRef },
      "Invalid repository or base ref",
    );
    const canonicalRoot = await this.#validateRepository(
      input.repositoryRoot,
      context,
      true,
    );
    const result = await this.#git(
      canonicalRoot,
      [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${input.baseRef}^{commit}`,
      ],
      context,
    );
    if (result.exitCode !== 0) {
      throw factoryError(
        "not_found",
        `Git base ref does not resolve to a commit: ${input.baseRef}`,
        {
          repositoryRoot: canonicalRoot,
          baseRef: input.baseRef,
        },
      );
    }

    const sha = parseInput(
      GitObjectIdSchema,
      text(result.stdout),
      "Git returned an invalid commit SHA",
    );
    this.#resolvedShas.set(
      this.#resolutionKey(canonicalRoot, input.baseRef),
      sha,
    );
    return sha;
  }

  async prepare(
    inputValue: PrepareWorkspaceInput,
    context: OperationContext,
  ): Promise<Workspace> {
    const input = parseInput(
      PrepareInputSchema,
      inputValue,
      "Invalid workspace preparation input",
    );
    const repositoryRoot = await this.#validateRepository(
      input.repositoryRoot,
      context,
      true,
    );
    const capturedSha = this.#resolvedShas.get(
      this.#resolutionKey(repositoryRoot, input.baseRef),
    );
    if (capturedSha !== undefined && capturedSha !== input.baseSha) {
      throw factoryError(
        "conflict",
        "Supplied base SHA does not match the resolved base ref",
        {
          repositoryRoot,
          baseRef: input.baseRef,
          suppliedBaseSha: input.baseSha,
          resolvedBaseSha: capturedSha,
        },
      );
    }

    const commit = await this.#git(
      repositoryRoot,
      ["cat-file", "-e", `${input.baseSha}^{commit}`],
      context,
    );
    if (commit.exitCode !== 0) {
      throw factoryError(
        "not_found",
        "Supplied base SHA is not a commit in the target repository",
        {
          repositoryRoot,
          baseSha: input.baseSha,
        },
      );
    }

    const taskId = input.taskId as string;
    const branchName = `factory/${taskId}`;
    this.#checkCancelled(context);
    try {
      await mkdir(this.#worktreeRoot, { recursive: true });
    } catch (cause) {
      throw factoryError(
        "workspace_error",
        `Unable to create worktree root: ${this.#worktreeRoot}`,
        { worktreeRoot: this.#worktreeRoot },
        cause,
      );
    }
    const worktreeRootMetadata = await lstat(this.#worktreeRoot);
    const canonicalWorktreeRoot = await realpath(this.#worktreeRoot);
    if (
      worktreeRootMetadata.isSymbolicLink() ||
      isWithin(repositoryRoot, canonicalWorktreeRoot)
    ) {
      throw factoryError(
        "policy_denied",
        "Worktree root must be a canonical path outside the source checkout",
        {
          repositoryRoot,
          worktreeRoot: this.#worktreeRoot,
          canonicalWorktreeRoot,
        },
      );
    }
    this.#worktreeRoot = canonicalWorktreeRoot;
    const worktreePath = resolve(canonicalWorktreeRoot, taskId);
    if (!isWithin(canonicalWorktreeRoot, worktreePath)) {
      throw factoryError(
        "invalid_input",
        "Managed worktree path escaped the configured root",
        { worktreePath },
      );
    }

    await this.#assertNoCollision(
      repositoryRoot,
      branchName,
      worktreePath,
      context,
    );

    const added = await this.#git(
      repositoryRoot,
      ["worktree", "add", "-b", branchName, "--", worktreePath, input.baseSha],
      context,
    );
    if (added.exitCode !== 0) {
      const collision =
        (await this.#pathExists(worktreePath)) ||
        (await this.#branchExists(repositoryRoot, branchName, context));
      throw factoryError(
        collision ? "conflict" : "workspace_error",
        collision
          ? "Workspace branch or path already exists"
          : "Git could not create the task worktree",
        { repositoryRoot, branchName, worktreePath },
      );
    }

    return parseInput(
      WorkspaceSchema,
      {
        repositoryRoot,
        worktreePath,
        branchName,
        baseRef: input.baseRef,
        baseSha: input.baseSha,
        preparedAt: this.#now(),
      },
      "Created workspace metadata is invalid",
    );
  }

  async captureSnapshot(
    workspaceValue: Workspace,
    budgetsValue: TaskBudgets,
    context: OperationContext,
  ): Promise<WorkspaceSnapshot> {
    const workspace = parseInput(
      WorkspaceSchema,
      workspaceValue,
      "Invalid workspace metadata",
    );
    const budgets = parseInput(
      TaskBudgetsSchema,
      budgetsValue,
      "Invalid workspace snapshot budgets",
    );
    await this.#assertManagedWorkspace(workspace, context);

    const base = await this.#git(
      workspace.worktreePath,
      ["cat-file", "-e", `${workspace.baseSha}^{commit}`],
      context,
    );
    if (base.exitCode !== 0) {
      throw factoryError(
        "workspace_error",
        "Workspace base SHA is unavailable",
        {
          baseSha: workspace.baseSha,
        },
      );
    }

    const hash = createHash("sha256");
    const snapshotBytes = {
      used: 0,
      limit: budgets.maxDiffBytes + budgets.maxOutputBytes,
    };
    this.#hashSnapshotPart(
      hash,
      "format",
      Buffer.from("factory-workspace-snapshot-v1"),
      snapshotBytes,
    );
    this.#hashSnapshotPart(
      hash,
      "base",
      Buffer.from(workspace.baseSha, "ascii"),
      snapshotBytes,
    );

    const commands: readonly (readonly [string, string[], number])[] = [
      [
        "status",
        ["status", "--porcelain=v2", "-z", "--untracked-files=all"],
        budgets.maxOutputBytes,
      ],
      [
        "staged",
        [
          "diff",
          "--cached",
          "--binary",
          "--full-index",
          workspace.baseSha,
          "--",
        ],
        budgets.maxDiffBytes,
      ],
      [
        "unstaged",
        ["diff", "--binary", "--full-index", "--"],
        budgets.maxDiffBytes,
      ],
    ];
    for (const [label, args, maxBytes] of commands) {
      const result = await this.#snapshotGit(
        workspace.worktreePath,
        args,
        context,
        maxBytes,
        label,
      );
      if (result.exitCode !== 0) {
        throw factoryError(
          "workspace_error",
          `Unable to capture workspace ${label} data`,
          {
            worktreePath: workspace.worktreePath,
          },
        );
      }
      this.#hashSnapshotPart(
        hash,
        label,
        Buffer.from(result.stdout),
        snapshotBytes,
      );
    }

    const untracked = await this.#snapshotGit(
      workspace.worktreePath,
      ["ls-files", "--others", "--exclude-standard", "-z", "--"],
      context,
      budgets.maxOutputBytes,
      "untracked paths",
    );
    if (untracked.exitCode !== 0) {
      throw factoryError(
        "workspace_error",
        "Unable to enumerate untracked files",
        {
          worktreePath: workspace.worktreePath,
        },
      );
    }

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
      this.#checkCancelled(context);
      const absolutePath = resolve(workspace.worktreePath, path);
      if (!isWithin(workspace.worktreePath, absolutePath)) {
        throw factoryError(
          "workspace_error",
          "Git reported an unsafe untracked path",
          { path },
        );
      }
      let metadata;
      try {
        metadata = await lstat(absolutePath);
        this.#checkCancelled(context);
      } catch (cause) {
        this.#throwSnapshotReadError(cause, path, context);
      }
      const mode = (metadata.mode & 0o7777).toString(8).padStart(4, "0");
      this.#hashSnapshotPart(
        hash,
        "untracked-path",
        Buffer.from(path),
        snapshotBytes,
      );
      this.#hashSnapshotPart(
        hash,
        "untracked-mode",
        Buffer.from(mode, "ascii"),
        snapshotBytes,
      );
      if (metadata.isSymbolicLink()) {
        let target;
        try {
          target = await readlink(absolutePath);
          this.#checkCancelled(context);
        } catch (cause) {
          this.#throwSnapshotReadError(cause, path, context);
        }
        this.#hashSnapshotPart(
          hash,
          "untracked-type",
          Buffer.from("symlink"),
          snapshotBytes,
        );
        this.#hashSnapshotPart(
          hash,
          "untracked-content",
          Buffer.from(target),
          snapshotBytes,
        );
      } else if (metadata.isFile()) {
        if (metadata.size > budgets.maxFileBytes) {
          throw factoryError(
            "budget_exhausted",
            "Untracked file exceeds the workspace snapshot file limit",
            { path, bytes: metadata.size, limit: budgets.maxFileBytes },
          );
        }
        this.#hashSnapshotPart(
          hash,
          "untracked-type",
          Buffer.from("file"),
          snapshotBytes,
        );
        await this.#hashSnapshotFile(
          hash,
          absolutePath,
          path,
          metadata.size,
          budgets.maxFileBytes,
          snapshotBytes,
          context,
        );
      } else {
        throw factoryError(
          "workspace_error",
          "Unsupported untracked filesystem entry",
          { path },
        );
      }
    }

    return parseInput(
      WorkspaceSnapshotSchema,
      { hash: hash.digest("hex"), capturedAt: this.#now() },
      "Captured workspace snapshot is invalid",
    );
  }

  async remove(
    workspaceValue: Workspace,
    context: OperationContext,
  ): Promise<void> {
    const workspace = parseInput(
      WorkspaceSchema,
      workspaceValue,
      "Invalid workspace metadata",
    );
    await this.#assertManagedWorkspace(workspace, context);
    const removed = await this.#git(
      workspace.repositoryRoot,
      ["worktree", "remove", "--force", "--", workspace.worktreePath],
      context,
    );
    if (removed.exitCode !== 0) {
      throw factoryError(
        "workspace_error",
        "Git could not remove the managed worktree",
        {
          worktreePath: workspace.worktreePath,
        },
      );
    }
  }

  async #validateRepository(
    repositoryRoot: string,
    context: OperationContext,
    requireClean: boolean,
  ): Promise<string> {
    this.#checkCancelled(context);
    let filesystemEntry;
    try {
      filesystemEntry = await stat(repositoryRoot);
    } catch (cause) {
      throw factoryError(
        "invalid_input",
        "Repository root does not exist",
        { repositoryRoot },
        cause,
      );
    }
    if (!filesystemEntry.isDirectory()) {
      throw factoryError(
        "invalid_input",
        "Repository root is not a directory",
        { repositoryRoot },
      );
    }

    const canonicalRoot = await realpath(repositoryRoot);
    const probe = await this.#git(
      canonicalRoot,
      [
        "rev-parse",
        "--is-inside-work-tree",
        "--is-bare-repository",
        "--show-toplevel",
      ],
      context,
    );
    if (probe.exitCode !== 0) {
      throw factoryError(
        "workspace_error",
        "Repository root is not a Git working tree",
        {
          repositoryRoot: canonicalRoot,
        },
      );
    }
    const lines = text(probe.stdout).split("\n");
    const topLevel = lines[2] === undefined ? "" : await realpath(lines[2]);
    if (
      lines[0] !== "true" ||
      lines[1] !== "false" ||
      topLevel !== canonicalRoot
    ) {
      throw factoryError(
        "workspace_error",
        "Repository must be a non-bare Git working tree root",
        {
          repositoryRoot: canonicalRoot,
        },
      );
    }

    if (requireClean) {
      const statusResult = await this.#git(
        canonicalRoot,
        ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        context,
      );
      if (statusResult.exitCode !== 0) {
        throw factoryError(
          "workspace_error",
          "Unable to inspect repository status",
          {
            repositoryRoot: canonicalRoot,
          },
        );
      }
      if (statusResult.stdout.length > 0) {
        throw factoryError(
          "workspace_error",
          "Repository must be clean before preparing a workspace",
          {
            repositoryRoot: canonicalRoot,
          },
        );
      }
    }
    return canonicalRoot;
  }

  async #assertNoCollision(
    repositoryRoot: string,
    branchName: string,
    worktreePath: string,
    context: OperationContext,
  ): Promise<void> {
    if (
      (await this.#pathExists(worktreePath)) ||
      (await this.#branchExists(repositoryRoot, branchName, context))
    ) {
      throw factoryError(
        "conflict",
        "Workspace branch or path already exists",
        {
          branchName,
          worktreePath,
        },
      );
    }
  }

  async #assertManagedWorkspace(
    workspace: Workspace,
    context: OperationContext,
  ): Promise<void> {
    const repositoryRoot = await this.#validateRepository(
      workspace.repositoryRoot,
      context,
      false,
    );
    const worktreeRootMetadata = await lstat(this.#worktreeRoot);
    const canonicalWorktreeRoot = await realpath(this.#worktreeRoot);
    if (worktreeRootMetadata.isSymbolicLink()) {
      throw factoryError(
        "policy_denied",
        "Configured worktree root must not be a symbolic link",
        {
          worktreeRoot: this.#worktreeRoot,
          canonicalWorktreeRoot,
        },
      );
    }
    const taskId = workspace.branchName.startsWith("factory/")
      ? workspace.branchName.slice("factory/".length)
      : "";
    const expectedPath = resolve(canonicalWorktreeRoot, taskId);
    if (
      !TaskIdSchema.safeParse(taskId).success ||
      workspace.worktreePath !== expectedPath ||
      !isWithin(canonicalWorktreeRoot, workspace.worktreePath)
    ) {
      throw factoryError(
        "policy_denied",
        "Refusing to operate on an unmanaged worktree",
        {
          worktreePath: workspace.worktreePath,
        },
      );
    }

    try {
      await realpath(workspace.worktreePath);
    } catch (cause) {
      throw factoryError(
        "workspace_error",
        "Managed worktree does not exist",
        {
          worktreePath: workspace.worktreePath,
        },
        cause,
      );
    }
    const sourceCommon = await this.#git(
      repositoryRoot,
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      context,
    );
    const worktreeCommon = await this.#git(
      workspace.worktreePath,
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      context,
    );
    const branch = await this.#git(
      workspace.worktreePath,
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      context,
    );
    if (
      sourceCommon.exitCode !== 0 ||
      worktreeCommon.exitCode !== 0 ||
      branch.exitCode !== 0 ||
      text(sourceCommon.stdout) !== text(worktreeCommon.stdout) ||
      text(branch.stdout) !== workspace.branchName
    ) {
      throw factoryError(
        "workspace_error",
        "Workspace is not the exact registered managed worktree",
        {
          worktreePath: workspace.worktreePath,
        },
      );
    }
  }

  async #branchExists(
    repositoryRoot: string,
    branchName: string,
    context: OperationContext,
  ): Promise<boolean> {
    const result = await this.#git(
      repositoryRoot,
      ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`],
      context,
    );
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      throw factoryError(
        "workspace_error",
        "Unable to inspect workspace branch",
        { branchName },
      );
    }
    return result.exitCode === 0;
  }

  async #pathExists(path: string): Promise<boolean> {
    try {
      await lstat(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw factoryError(
        "workspace_error",
        "Unable to inspect worktree path",
        { path },
        error,
      );
    }
  }

  async #git(
    cwd: string,
    args: readonly string[],
    context: OperationContext,
    maxBuffer?: number,
  ): Promise<GitResult> {
    this.#checkCancelled(context);
    try {
      const result = await execa("git", [...args], {
        cwd,
        cancelSignal: context.signal,
        encoding: "buffer",
        stripFinalNewline: false,
        reject: false,
        ...(maxBuffer === undefined ? {} : { maxBuffer }),
      });
      if (result.isCanceled || context.signal.aborted) {
        throw factoryError("cancelled", "Workspace operation was cancelled");
      }
      return {
        exitCode: result.exitCode ?? 1,
        isMaxBuffer: result.isMaxBuffer,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    } catch (cause) {
      if (cause instanceof FactoryError) throw cause;
      if (context.signal.aborted) {
        throw factoryError(
          "cancelled",
          "Workspace operation was cancelled",
          null,
          cause,
        );
      }
      throw factoryError(
        "workspace_error",
        "Unable to execute Git",
        { cwd, args: [...args] },
        cause,
      );
    }
  }

  async #snapshotGit(
    cwd: string,
    args: readonly string[],
    context: OperationContext,
    maxBytes: number,
    label: string,
  ): Promise<GitResult> {
    const result = await this.#git(cwd, args, context, maxBytes);
    if (result.isMaxBuffer) {
      throw factoryError(
        "budget_exhausted",
        `Workspace snapshot ${label} exceeds its output limit`,
        { label, limit: maxBytes },
      );
    }
    return result;
  }

  #checkCancelled(context: OperationContext): void {
    if (context.signal.aborted) {
      throw factoryError("cancelled", "Workspace operation was cancelled");
    }
  }

  #resolutionKey(repositoryRoot: string, baseRef: string): string {
    return `${repositoryRoot}\0${baseRef}`;
  }

  #hashPart(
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

  #hashSnapshotPart(
    hash: ReturnType<typeof createHash>,
    label: string,
    value: Uint8Array,
    bytes: { used: number; limit: number },
  ): void {
    this.#consumeSnapshotBytes(
      bytes,
      12 + Buffer.byteLength(label, "utf8") + value.length,
    );
    this.#hashPart(hash, label, value);
  }

  async #hashSnapshotFile(
    hash: ReturnType<typeof createHash>,
    absolutePath: string,
    path: string,
    expectedBytes: number,
    maxFileBytes: number,
    snapshotBytes: { used: number; limit: number },
    context: OperationContext,
  ): Promise<void> {
    const labelBytes = Buffer.from("untracked-content", "utf8");
    const lengths = Buffer.allocUnsafe(12);
    lengths.writeUInt32BE(labelBytes.length, 0);
    lengths.writeBigUInt64BE(BigInt(expectedBytes), 4);
    this.#consumeSnapshotBytes(
      snapshotBytes,
      lengths.length + labelBytes.length,
    );
    hash.update(lengths);
    hash.update(labelBytes);

    let fileBytes = 0;
    try {
      for await (const chunkValue of createReadStream(absolutePath, {
        signal: context.signal,
      })) {
        this.#checkCancelled(context);
        const chunk = Buffer.from(chunkValue as Uint8Array);
        fileBytes += chunk.length;
        if (fileBytes > maxFileBytes) {
          throw factoryError(
            "budget_exhausted",
            "Untracked file exceeds the workspace snapshot file limit",
            { path, bytes: fileBytes, limit: maxFileBytes },
          );
        }
        this.#consumeSnapshotBytes(snapshotBytes, chunk.length);
        hash.update(chunk);
      }
    } catch (cause) {
      if (cause instanceof FactoryError) throw cause;
      if (context.signal.aborted) {
        throw factoryError(
          "cancelled",
          "Workspace operation was cancelled",
          null,
          cause,
        );
      }
      throw factoryError(
        "workspace_error",
        "Unable to read an untracked file for the workspace snapshot",
        { path },
        cause,
      );
    }
    if (fileBytes !== expectedBytes) {
      throw factoryError(
        "workspace_error",
        "Untracked file changed while capturing the workspace snapshot",
        { path, expectedBytes, actualBytes: fileBytes },
      );
    }
  }

  #consumeSnapshotBytes(
    bytes: { used: number; limit: number },
    added: number,
  ): void {
    bytes.used += added;
    if (bytes.used > bytes.limit) {
      throw factoryError(
        "budget_exhausted",
        "Workspace snapshot exceeds its total byte limit",
        { bytes: bytes.used, limit: bytes.limit },
      );
    }
  }

  #throwSnapshotReadError(
    cause: unknown,
    path: string,
    context: OperationContext,
  ): never {
    if (cause instanceof FactoryError) throw cause;
    if (context.signal.aborted) {
      throw factoryError(
        "cancelled",
        "Workspace operation was cancelled",
        null,
        cause,
      );
    }
    throw factoryError(
      "workspace_error",
      "Unable to inspect an untracked workspace entry",
      { path },
      cause,
    );
  }
}
