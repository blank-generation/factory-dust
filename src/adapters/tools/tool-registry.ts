import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import {
  ModelToolCallSchema,
  TaskBudgetsSchema,
  TaskPolicySnapshotSchema,
  ToolDefinitionSchema,
  ToolExecutionResultSchema,
  ToolNameSchema,
  WorkspaceSnapshotSchema,
  type JsonValue,
  type ModelToolCall,
  type TaskBudgets,
  type TaskPolicySnapshot,
  type ToolDefinition,
  type ToolExecutionResult,
  type ToolName,
  type Workspace,
  type WorkspaceSnapshot,
} from "../../domain/index.js";
import type {
  OperationContext,
  ToolExecutionContext,
  ToolRegistry,
  VerificationRunner,
} from "../../ports/index.js";

import { toolError } from "./errors.js";
import { PathGuard } from "./path-guard.js";
import { runProcess } from "./process.js";

const RelativePathSchema = z.string().min(1).max(4_096);
const ReadFileInputSchema = z.object({ path: RelativePathSchema }).strict();
const ReadFileOutputSchema = z
  .object({
    path: z.string(),
    content: z.string(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
const WriteFileInputSchema = z
  .object({ path: RelativePathSchema, content: z.string() })
  .strict();
const WriteFileOutputSchema = z
  .object({
    path: z.string(),
    bytes: z.number().int().nonnegative(),
    created: z.boolean(),
  })
  .strict();
const EditFileInputSchema = z
  .object({
    path: RelativePathSchema,
    oldString: z.string().min(1).max(1_000_000),
    newString: z.string().max(1_000_000),
    replaceAll: z.boolean().default(false),
  })
  .strict();
const EditFileOutputSchema = z
  .object({
    path: z.string(),
    bytes: z.number().int().nonnegative(),
    replacements: z.number().int().positive(),
  })
  .strict();
const SearchFilesInputSchema = z
  .object({ pattern: z.string().min(1).max(16_384), path: RelativePathSchema })
  .strict();
const SearchFilesOutputSchema = z
  .object({
    matches: z.string(),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
const RunVerificationInputSchema = z
  .object({
    commandNames: z
      .array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/))
      .min(1)
      .max(20),
  })
  .strict();
const GitDiffInputSchema = z.object({}).strict();
const BoundedContentSchema = z
  .object({
    content: z.string(),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    truncated: z.boolean(),
  })
  .strict();
const UntrackedFileSchema = z
  .object({
    path: z.string(),
    bytes: z.number().int().nonnegative(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    content: z.string().nullable(),
    truncated: z.boolean(),
    binary: z.boolean(),
    omittedReason: z.enum(["denied", "oversized", "output_limit"]).nullable(),
  })
  .strict();
const OmittedTrackedChangeSchema = z
  .object({
    status: z.string().min(1),
    paths: z.array(z.string().min(1)).min(1).max(2),
    reason: z.literal("path_policy"),
  })
  .strict();
export const GitDiffOutputSchema = z
  .object({
    baseSha: z.string(),
    tracked: BoundedContentSchema,
    omittedTracked: z.array(OmittedTrackedChangeSchema),
    untracked: z.array(UntrackedFileSchema),
    truncated: z.boolean(),
  })
  .strict();

type InputSchema = z.ZodType<JsonValue>;

interface RegisteredTool {
  definition: ToolDefinition;
  input: InputSchema;
  execute(
    input: JsonValue,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult>;
}

export interface CentralToolRegistryOptions {
  policy: TaskPolicySnapshot;
  budgets: TaskBudgets;
  verificationRunner: VerificationRunner;
  captureSnapshot?: (
    workspace: Workspace,
    context: OperationContext,
  ) => Promise<WorkspaceSnapshot>;
  searchExecutable?: string;
  gitExecutable?: string;
  environment?: NodeJS.ProcessEnv;
}

function parseJson(input: string): JsonValue {
  try {
    return z.json().parse(JSON.parse(input));
  } catch (cause) {
    throw toolError(
      "invalid_input",
      "Tool arguments are not valid JSON",
      null,
      cause,
    );
  }
}

function inputSchema(schema: z.ZodType): JsonValue {
  return z.json().parse(z.toJSONSchema(schema));
}

function definition(
  name: string,
  description: string,
  schema: z.ZodType,
): ToolDefinition {
  return ToolDefinitionSchema.parse({
    name,
    description,
    inputSchema: inputSchema(schema),
  });
}

function parseInput<T>(
  schema: z.ZodType<T>,
  input: JsonValue,
  name: string,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw toolError(
      "invalid_input",
      `Invalid ${name} input`,
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

function processEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  if (environment.PATH !== undefined) result.PATH = environment.PATH;
  if (environment.TMPDIR !== undefined) result.TMPDIR = environment.TMPDIR;
  return result;
}

function escapeGlob(path: string): string {
  return path.replace(/[\\*?[\]{}!]/g, "\\$&");
}

function parseNameStatus(
  output: string,
): { status: string; paths: string[] }[] {
  const fields = output.split("\0");
  if (fields.at(-1) === "") fields.pop();
  const changes: { status: string; paths: string[] }[] = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index++];
    const firstPath = fields[index++];
    if (status === undefined || firstPath === undefined) {
      throw toolError("tool_error", "Git returned malformed change metadata");
    }
    const paths = [firstPath];
    if (status.startsWith("R") || status.startsWith("C")) {
      const secondPath = fields[index++];
      if (secondPath === undefined) {
        throw toolError("tool_error", "Git returned malformed rename metadata");
      }
      paths.push(secondPath);
    }
    changes.push({ status, paths });
  }
  return changes;
}

async function hashFile(
  path: string,
  retainBytes: number,
): Promise<{
  bytes: number;
  sha256: string;
  retained: Buffer;
  binary: boolean;
}> {
  const hash = createHash("sha256");
  const retained: Uint8Array[] = [];
  let retainedBytes = 0;
  let bytes = 0;
  let binary = false;
  for await (const chunkValue of createReadStream(path)) {
    const chunk = Buffer.from(chunkValue as Uint8Array);
    bytes += chunk.length;
    hash.update(chunk);
    if (bytes - chunk.length < 8_192 && chunk.subarray(0, 8_192).includes(0))
      binary = true;
    if (retainedBytes < retainBytes) {
      const part = chunk.subarray(0, retainBytes - retainedBytes);
      retained.push(part);
      retainedBytes += part.length;
    }
  }
  return {
    bytes,
    sha256: hash.digest("hex"),
    retained: Buffer.concat(retained),
    binary,
  };
}

export class CentralToolRegistry implements ToolRegistry {
  readonly #policy: TaskPolicySnapshot;
  readonly #budgets: TaskBudgets;
  readonly #guard: PathGuard;
  readonly #verificationRunner: VerificationRunner;
  readonly #captureSnapshot:
    | ((
        workspace: Workspace,
        context: OperationContext,
      ) => Promise<WorkspaceSnapshot>)
    | undefined;
  readonly #searchExecutable: string;
  readonly #gitExecutable: string;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #tools: ReadonlyMap<ToolName, RegisteredTool>;

  constructor(options: CentralToolRegistryOptions) {
    this.#policy = TaskPolicySnapshotSchema.parse(options.policy);
    this.#budgets = TaskBudgetsSchema.parse(options.budgets);
    this.#guard = new PathGuard(this.#policy, this.#budgets);
    this.#verificationRunner = options.verificationRunner;
    this.#captureSnapshot = options.captureSnapshot;
    this.#searchExecutable = options.searchExecutable ?? "rg";
    this.#gitExecutable = options.gitExecutable ?? "git";
    this.#environment = processEnvironment(options.environment ?? process.env);
    this.#tools = new Map<ToolName, RegisteredTool>([
      [ToolNameSchema.parse("read_file"), this.#readFileTool()],
      [ToolNameSchema.parse("write_file"), this.#writeFileTool()],
      [ToolNameSchema.parse("edit_file"), this.#editFileTool()],
      [ToolNameSchema.parse("search_files"), this.#searchFilesTool()],
      [ToolNameSchema.parse("run_verification"), this.#runVerificationTool()],
      [ToolNameSchema.parse("git_diff"), this.#gitDiffTool()],
    ]);
  }

  definitions(names: ReadonlySet<ToolName>): ToolDefinition[] {
    return [...names]
      .filter((name) => this.#policy.allowedTools.includes(name))
      .map((name) => this.#tools.get(name)?.definition)
      .filter((value): value is ToolDefinition => value !== undefined);
  }

  async captureDiff(
    context: ToolExecutionContext,
  ): Promise<z.infer<typeof GitDiffOutputSchema>> {
    const result = await this.#gitDiffTool().execute({}, context);
    return GitDiffOutputSchema.parse(result.output);
  }

  validateInput(name: ToolName, input: JsonValue): JsonValue {
    if (!this.#policy.allowedTools.includes(name)) {
      throw toolError("policy_denied", "Tool is not allowed by task policy", {
        name,
      });
    }
    const tool = this.#tools.get(name);
    if (tool === undefined)
      throw toolError("policy_denied", "Unknown tool", { name });
    return tool.input.parse(input);
  }

  async execute(
    callValue: ModelToolCall,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const rawName = (callValue as { name?: unknown }).name;
    if (
      typeof rawName !== "string" ||
      !context.allowedTools.has(rawName) ||
      !this.#policy.allowedTools.includes(rawName)
    ) {
      throw toolError(
        "policy_denied",
        "Tool is not allowed for this execution",
        {
          name: typeof rawName === "string" ? rawName : null,
        },
      );
    }
    const call = ModelToolCallSchema.safeParse(callValue);
    if (!call.success)
      throw toolError("invalid_input", "Invalid tool call envelope");
    const tool = this.#tools.get(call.data.name);
    if (tool === undefined)
      throw toolError("policy_denied", "Unknown tool", {
        name: call.data.name,
      });
    const input = parseJson(call.data.argumentsJson);
    return ToolExecutionResultSchema.parse(
      await tool.execute(tool.input.parse(input), context),
    );
  }

  #readFileTool(): RegisteredTool {
    return {
      definition: definition(
        "read_file",
        "Read one permitted regular UTF-8 file.",
        ReadFileInputSchema,
      ),
      input: ReadFileInputSchema,
      execute: async (value, context) => {
        const input = parseInput(ReadFileInputSchema, value, "read_file");
        const guarded = await this.#guard.resolve(
          context.workspace.worktreePath,
          input.path,
          "read",
        );
        const file = await stat(guarded.absolutePath);
        if (!file.isFile())
          throw toolError("policy_denied", "Only regular files are readable");
        if (file.size > this.#budgets.maxFileBytes) {
          throw toolError(
            "policy_denied",
            "File exceeds the configured read limit",
            {
              path: guarded.relativePath,
              bytes: file.size,
              limit: this.#budgets.maxFileBytes,
            },
          );
        }
        const content = await readFile(guarded.absolutePath, {
          signal: context.signal,
        });
        if (content.length > this.#budgets.maxFileBytes) {
          throw toolError(
            "policy_denied",
            "File grew beyond the configured read limit",
          );
        }
        return {
          output: ReadFileOutputSchema.parse({
            path: guarded.relativePath,
            content: content.toString("utf8"),
            bytes: content.length,
          }),
          truncated: false,
        };
      },
    };
  }

  #writeFileTool(): RegisteredTool {
    return {
      definition: definition(
        "write_file",
        "Atomically write one permitted regular UTF-8 file.",
        WriteFileInputSchema,
      ),
      input: WriteFileInputSchema,
      execute: async (value, context) => {
        const input = parseInput(WriteFileInputSchema, value, "write_file");
        const bytes = Buffer.byteLength(input.content);
        if (bytes > this.#budgets.maxFileBytes) {
          throw toolError(
            "policy_denied",
            "Write exceeds the configured file limit",
            {
              bytes,
              limit: this.#budgets.maxFileBytes,
            },
          );
        }
        this.#guard.assertWritableExtension(input.path.replaceAll("\\", "/"));
        const guarded = await this.#guard.resolve(
          context.workspace.worktreePath,
          input.path,
          "write",
          {
            allowMissing: true,
          },
        );
        const parent = await lstat(dirname(guarded.absolutePath));
        if (parent.isSymbolicLink() || !parent.isDirectory()) {
          throw toolError(
            "policy_denied",
            "Write parent must be a real directory",
          );
        }
        const temporary = `${guarded.absolutePath}.factory-${randomUUID()}.tmp`;
        let handle;
        try {
          handle = await open(temporary, "wx", 0o600);
          await handle.writeFile(input.content, { encoding: "utf8" });
          await handle.sync();
          await handle.close();
          handle = undefined;
          await rename(temporary, guarded.absolutePath);
        } catch (cause) {
          await handle?.close().catch(() => undefined);
          await unlink(temporary).catch(() => undefined);
          throw toolError(
            "tool_error",
            "Atomic file write failed",
            { path: guarded.relativePath },
            cause,
          );
        }
        return {
          output: WriteFileOutputSchema.parse({
            path: guarded.relativePath,
            bytes,
            created: !guarded.exists,
          }),
          truncated: false,
        };
      },
    };
  }

  #editFileTool(): RegisteredTool {
    return {
      definition: definition(
        "edit_file",
        "Replace an exact string in one permitted UTF-8 file. Prefer this over write_file for targeted changes. Set replaceAll to change every occurrence.",
        EditFileInputSchema,
      ),
      input: EditFileInputSchema,
      execute: async (value, context) => {
        const input = parseInput(EditFileInputSchema, value, "edit_file");
        this.#guard.assertWritableExtension(input.path.replaceAll("\\", "/"));
        const guarded = await this.#guard.resolve(
          context.workspace.worktreePath,
          input.path,
          "write",
        );
        const stats = await stat(guarded.absolutePath);
        if (stats.size > this.#budgets.maxFileBytes) {
          throw toolError(
            "policy_denied",
            "File exceeds the configured edit limit",
            { bytes: stats.size, limit: this.#budgets.maxFileBytes },
          );
        }
        const original = await readFile(guarded.absolutePath, "utf8");
        const occurrences = original.split(input.oldString).length - 1;
        if (occurrences === 0) {
          throw toolError(
            "invalid_input",
            "oldString was not found in the file",
            { path: guarded.relativePath },
          );
        }
        if (occurrences > 1 && !input.replaceAll) {
          throw toolError(
            "invalid_input",
            "oldString is not unique; add more context or set replaceAll",
            { path: guarded.relativePath, occurrences },
          );
        }
        const updated = input.replaceAll
          ? original.split(input.oldString).join(input.newString)
          : // A replacer function keeps `$` sequences in newString literal.
            original.replace(input.oldString, () => input.newString);
        const bytes = Buffer.byteLength(updated);
        if (bytes > this.#budgets.maxFileBytes) {
          throw toolError(
            "policy_denied",
            "Edit exceeds the configured file limit",
            { bytes, limit: this.#budgets.maxFileBytes },
          );
        }
        const temporary = `${guarded.absolutePath}.factory-${randomUUID()}.tmp`;
        let handle;
        try {
          handle = await open(temporary, "wx", 0o600);
          await handle.writeFile(updated, { encoding: "utf8" });
          await handle.sync();
          await handle.close();
          handle = undefined;
          await rename(temporary, guarded.absolutePath);
        } catch (cause) {
          await handle?.close().catch(() => undefined);
          await unlink(temporary).catch(() => undefined);
          throw toolError(
            "tool_error",
            "Atomic file edit failed",
            { path: guarded.relativePath },
            cause,
          );
        }
        return {
          output: EditFileOutputSchema.parse({
            path: guarded.relativePath,
            bytes,
            replacements: input.replaceAll ? occurrences : 1,
          }),
          truncated: false,
        };
      },
    };
  }

  #searchFilesTool(): RegisteredTool {
    return {
      definition: definition(
        "search_files",
        "Search permitted files with a fixed ripgrep invocation.",
        SearchFilesInputSchema,
      ),
      input: SearchFilesInputSchema,
      execute: async (value, context) => {
        const input = parseInput(SearchFilesInputSchema, value, "search_files");
        const guarded = await this.#guard.resolve(
          context.workspace.worktreePath,
          input.path,
          "read",
          {
            allowDirectory: true,
          },
        );
        const args = [
          "--no-heading",
          "--line-number",
          "--color=never",
          "--glob",
          "!.git/**",
        ];
        for (const denied of this.#policy.deniedPaths) {
          const literal = escapeGlob(denied.replaceAll("\\", "/"));
          args.push("--iglob", `!${literal}`, "--iglob", `!${literal}/**`);
        }
        args.push("--", input.pattern, guarded.relativePath);
        const result = await runProcess({
          executable: this.#searchExecutable,
          args,
          cwd: context.workspace.worktreePath,
          env: this.#environment,
          timeoutMs: this.#budgets.toolTimeoutMs,
          signal: context.signal,
          maxStdoutBytes: this.#budgets.maxOutputBytes,
          maxStderrBytes: this.#budgets.maxOutputBytes,
        });
        if (result.timedOut)
          throw toolError("timeout", "File search timed out");
        if (result.exitCode !== 0 && result.exitCode !== 1) {
          throw toolError("tool_error", "File search failed", {
            exitCode: result.exitCode,
            stderr: result.stderr.content,
            stderrTruncated: result.stderr.truncated,
          });
        }
        return {
          output: SearchFilesOutputSchema.parse({
            matches: result.stdout.content,
            bytes: result.stdout.bytes,
            sha256: result.stdout.sha256,
          }),
          truncated: result.stdout.truncated,
        };
      },
    };
  }

  #runVerificationTool(): RegisteredTool {
    return {
      definition: definition(
        "run_verification",
        "Run named operator-snapshotted verification commands.",
        RunVerificationInputSchema,
      ),
      input: RunVerificationInputSchema,
      execute: async (value, context) => {
        const input = parseInput(
          RunVerificationInputSchema,
          value,
          "run_verification",
        );
        if (this.#captureSnapshot === undefined) {
          throw toolError(
            "tool_error",
            "run_verification is not configured with a snapshot provider",
          );
        }
        const snapshot = WorkspaceSnapshotSchema.parse(
          await this.#captureSnapshot(context.workspace, context),
        );
        const output = await this.#verificationRunner.run(
          {
            taskId: context.taskId,
            workspace: context.workspace,
            snapshot,
            commandNames: input.commandNames,
          },
          context,
        );
        return {
          output: z.json().parse(output),
          truncated: output.commands.some(
            (command) => command.stdoutTruncated || command.stderrTruncated,
          ),
        };
      },
    };
  }

  #gitDiffTool(): RegisteredTool {
    return {
      definition: definition(
        "git_diff",
        "Return all workspace changes relative to the captured base SHA.",
        GitDiffInputSchema,
      ),
      input: GitDiffInputSchema,
      execute: async (value, context) => {
        parseInput(GitDiffInputSchema, value, "git_diff");
        const readablePathspecs = this.#policy.readablePaths.map(
          (path) => `:(top,literal)${path.replaceAll("\\", "/")}`,
        );
        const deniedPathspecs = this.#policy.deniedPaths.map(
          (path) => `:(top,exclude,literal,icase)${path.replaceAll("\\", "/")}`,
        );
        const trackedResult = await runProcess({
          executable: this.#gitExecutable,
          args: [
            "diff",
            "--binary",
            "--full-index",
            "--find-renames",
            "--no-ext-diff",
            context.workspace.baseSha,
            "--",
            ...readablePathspecs,
            ...deniedPathspecs,
          ],
          cwd: context.workspace.worktreePath,
          env: this.#environment,
          timeoutMs: this.#budgets.toolTimeoutMs,
          signal: context.signal,
          maxStdoutBytes: this.#budgets.maxDiffBytes,
          maxStderrBytes: this.#budgets.maxOutputBytes,
        });
        if (trackedResult.timedOut)
          throw toolError("timeout", "Git diff timed out");
        if (trackedResult.exitCode !== 0) {
          throw toolError("tool_error", "Git diff failed", {
            stderr: trackedResult.stderr.content,
          });
        }
        const statusResult = await runProcess({
          executable: this.#gitExecutable,
          args: [
            "diff",
            "--name-status",
            "-z",
            "--find-renames",
            context.workspace.baseSha,
            "--",
          ],
          cwd: context.workspace.worktreePath,
          env: this.#environment,
          timeoutMs: this.#budgets.toolTimeoutMs,
          signal: context.signal,
          maxStdoutBytes: 100_000_000,
          maxStderrBytes: this.#budgets.maxOutputBytes,
        });
        if (
          statusResult.timedOut ||
          statusResult.exitCode !== 0 ||
          statusResult.stdout.truncated
        ) {
          throw toolError(
            "tool_error",
            "Unable to enumerate all tracked changes",
          );
        }
        const omittedTracked = parseNameStatus(statusResult.stdout.content)
          .filter((change) =>
            change.paths.some((path) => !this.#guard.isReadable(path)),
          )
          .map((change) => ({ ...change, reason: "path_policy" as const }));
        const untrackedResult = await runProcess({
          executable: this.#gitExecutable,
          args: ["ls-files", "--others", "--exclude-standard", "-z", "--"],
          cwd: context.workspace.worktreePath,
          env: this.#environment,
          timeoutMs: this.#budgets.toolTimeoutMs,
          signal: context.signal,
          maxStdoutBytes: 100_000_000,
          maxStderrBytes: this.#budgets.maxOutputBytes,
        });
        if (untrackedResult.timedOut)
          throw toolError("timeout", "Untracked file enumeration timed out");
        if (
          untrackedResult.exitCode !== 0 ||
          untrackedResult.stdout.truncated
        ) {
          throw toolError(
            "tool_error",
            "Unable to enumerate all untracked files",
          );
        }

        let remaining = Math.max(
          0,
          this.#budgets.maxDiffBytes -
            Buffer.byteLength(trackedResult.stdout.content),
        );
        const untracked = [];
        const paths = untrackedResult.stdout.content
          .split("\0")
          .filter(Boolean)
          .sort();
        for (const path of paths) {
          if (context.signal.aborted)
            throw toolError("cancelled", "Git diff was cancelled");
          if (!this.#guard.isReadable(path)) {
            const absolutePath = `${context.workspace.worktreePath}/${path}`;
            const entry = await lstat(absolutePath);
            if (entry.isSymbolicLink() || !entry.isFile()) {
              throw toolError(
                "policy_denied",
                "Untracked diff entry is not a regular file",
                { path },
              );
            }
            untracked.push({
              path,
              bytes: entry.size,
              sha256: null,
              content: null,
              truncated: true,
              binary: false,
              omittedReason: "denied" as const,
            });
            continue;
          }
          const guarded = await this.#guard.resolve(
            context.workspace.worktreePath,
            path,
            "read",
          );
          const file = await stat(guarded.absolutePath);
          const mayInclude =
            file.size <= this.#budgets.maxFileBytes && remaining > 0;
          const hashed = await hashFile(
            guarded.absolutePath,
            mayInclude ? remaining : 0,
          );
          const complete =
            mayInclude &&
            hashed.retained.length === hashed.bytes &&
            !hashed.binary;
          const content = complete ? hashed.retained.toString("utf8") : null;
          if (content !== null) remaining -= Buffer.byteLength(content);
          untracked.push({
            path,
            bytes: hashed.bytes,
            sha256: hashed.sha256,
            content,
            truncated: !complete,
            binary: hashed.binary,
            omittedReason: complete
              ? null
              : file.size > this.#budgets.maxFileBytes
                ? ("oversized" as const)
                : ("output_limit" as const),
          });
        }
        const output = GitDiffOutputSchema.parse({
          baseSha: context.workspace.baseSha,
          tracked: trackedResult.stdout,
          omittedTracked,
          untracked,
          truncated:
            trackedResult.stdout.truncated ||
            untracked.some((file) => file.truncated),
        });
        return { output, truncated: output.truncated };
      },
    };
  }
}
