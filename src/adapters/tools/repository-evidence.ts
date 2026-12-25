import type {
  DiffProvider,
  RepositoryContextCollector,
} from "../../application/tasks/ports.js";
import { FactoryError, type Task, type Workspace } from "../../domain/index.js";
import type { IdGenerator, OperationContext } from "../../ports/index.js";
import { PathGuard } from "./path-guard.js";
import { runProcess } from "./process.js";
import { CentralToolRegistry } from "./tool-registry.js";
import { ConstrainedVerificationRunner } from "./verification-runner.js";

export class RepositoryEvidence
  implements RepositoryContextCollector, DiffProvider
{
  constructor(private readonly ids: IdGenerator) {}

  async collect(
    workspace: Workspace,
    context: OperationContext,
    task: Task,
  ): Promise<string> {
    const guard = new PathGuard(task.policy, task.budgets);
    const result = await runProcess({
      executable: "git",
      args: ["ls-files", "-z"],
      cwd: workspace.worktreePath,
      env: { PATH: process.env.PATH },
      signal: context.signal,
      timeoutMs: task.budgets.toolTimeoutMs,
      maxStdoutBytes: Math.min(task.budgets.maxOutputBytes, 1_000_000),
      maxStderrBytes: task.budgets.maxOutputBytes,
    });
    if (result.timedOut || result.exitCode !== 0 || result.stdout.truncated) {
      throw new FactoryError({
        code: "workspace_error",
        message: "Cannot collect complete repository listing",
        retryable: false,
        details: null,
      });
    }
    const paths = result.stdout.content
      .split("\0")
      .filter((path) => path !== "" && guard.isReadable(path))
      .sort();
    const text = JSON.stringify({
      readableTrackedPaths: paths,
      verificationCommands: task.policy.verificationCommands.map(
        (command) => command.name,
      ),
    });
    if (
      Buffer.byteLength(text) > Math.min(task.budgets.maxOutputBytes, 1_000_000)
    ) {
      throw new FactoryError({
        code: "budget_exhausted",
        message: "Repository listing exceeds context budget",
        retryable: false,
        details: null,
      });
    }
    return text;
  }

  async capture(
    workspace: Workspace,
    context: OperationContext,
    task: Task,
  ): Promise<string> {
    const verificationRunner = new ConstrainedVerificationRunner({
      policy: task.policy,
      budgets: task.budgets,
    });
    const registry = new CentralToolRegistry({
      policy: task.policy,
      budgets: task.budgets,
      verificationRunner,
    });
    const diff = await registry.captureDiff({
      ...context,
      workspace,
      taskId: task.id,
      agentRunId: this.ids.agentRunId(),
      allowedTools: new Set(),
    });
    if (diff.omittedTracked.length > 0) {
      throw new FactoryError({
        code: "policy_denied",
        message: "Changes outside readable policy cannot be reviewed",
        retryable: false,
        details: null,
      });
    }
    const text = JSON.stringify(diff);
    if (diff.truncated || Buffer.byteLength(text) > task.budgets.maxDiffBytes) {
      throw new FactoryError({
        code: "budget_exhausted",
        message: "Complete review diff is unavailable within budget",
        retryable: false,
        details: null,
      });
    }
    return text;
  }
}
