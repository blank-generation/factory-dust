import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  TaskBudgetsSchema,
  TaskIdSchema,
  TaskPolicySnapshotSchema,
  VerificationEvidenceSchema,
  VerificationRunIdSchema,
  WorkspaceSchema,
  WorkspaceSnapshotSchema,
  type TaskBudgets,
  type TaskPolicySnapshot,
  type VerificationEvidence,
} from "../../domain/index.js";
import type {
  OperationContext,
  VerificationInput,
  VerificationRunner,
} from "../../ports/index.js";

import { toolError } from "./errors.js";
import { runProcess } from "./process.js";

const VerificationInputSchema = z
  .object({
    taskId: TaskIdSchema,
    workspace: WorkspaceSchema,
    snapshot: WorkspaceSnapshotSchema,
    commandNames: z
      .array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/))
      .min(1)
      .max(20),
  })
  .strict();

export interface ConstrainedVerificationRunnerOptions {
  policy: TaskPolicySnapshot;
  budgets: TaskBudgets;
  now?: () => string;
  verificationRunId?: () => string;
  environment?: NodeJS.ProcessEnv;
}

export class ConstrainedVerificationRunner implements VerificationRunner {
  readonly #policy: TaskPolicySnapshot;
  readonly #budgets: TaskBudgets;
  readonly #now: () => string;
  readonly #verificationRunId: () => string;
  readonly #environment: NodeJS.ProcessEnv;

  constructor(options: ConstrainedVerificationRunnerOptions) {
    this.#policy = TaskPolicySnapshotSchema.parse(options.policy);
    this.#budgets = TaskBudgetsSchema.parse(options.budgets);
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#verificationRunId =
      options.verificationRunId ??
      (() => `verification_${randomUUID().replaceAll("-", "")}`);
    this.#environment = options.environment ?? process.env;
  }

  async run(
    inputValue: VerificationInput,
    context: OperationContext,
  ): Promise<VerificationEvidence> {
    const parsed = VerificationInputSchema.safeParse(inputValue);
    if (!parsed.success) {
      throw toolError(
        "invalid_input",
        "Invalid verification input",
        parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      );
    }
    const input = parsed.data;
    const commands = input.commandNames.map((name) => {
      const command = this.#policy.verificationCommands.find(
        (candidate) => candidate.name === name,
      );
      if (command === undefined) {
        throw toolError(
          "policy_denied",
          "Verification command is not in the task snapshot",
          {
            name,
          },
        );
      }
      return command;
    });

    const startedAt = this.#now();
    const results = [];
    for (const command of commands) {
      const commandStartedAt = this.#now();
      const started = Date.now();
      const environment: NodeJS.ProcessEnv = { ...command.fixedEnvironment };
      for (const name of command.inheritEnvironment) {
        const value = this.#environment[name];
        if (value !== undefined) environment[name] = value;
      }
      const result = await runProcess({
        executable: command.executable,
        args: command.args,
        cwd: input.workspace.worktreePath,
        env: environment,
        timeoutMs: Math.min(command.timeoutMs, this.#budgets.toolTimeoutMs),
        signal: context.signal,
        maxStdoutBytes: this.#budgets.maxOutputBytes,
        maxStderrBytes: this.#budgets.maxOutputBytes,
      });
      results.push({
        name: command.name,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        startedAt: commandStartedAt,
        completedAt: this.#now(),
        durationMs: Math.max(0, Date.now() - started),
        stdout: result.stdout.content,
        stderr: result.stderr.content,
        stdoutTruncated: result.stdout.truncated,
        stderrTruncated: result.stderr.truncated,
      });
      if (result.timedOut) break;
    }

    return VerificationEvidenceSchema.parse({
      id: VerificationRunIdSchema.parse(this.#verificationRunId()),
      passed:
        results.length === commands.length &&
        results.every((result) => result.exitCode === 0 && !result.timedOut),
      snapshotHash: input.snapshot.hash,
      commands: results,
      startedAt,
      completedAt: this.#now(),
    });
  }
}
