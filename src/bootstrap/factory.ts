import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { FastifyInstance } from "fastify";

import { createApiServer, listenApiServer } from "../adapters/api/index.js";
import {
  createOpenAIProvider,
  createOpenAICompatibleProvider,
} from "../adapters/models/openai-chat-completions.js";
import { MeteredProvider } from "../adapters/models/metered-provider.js";
import {
  openPersistenceDatabase,
  SqliteTaskRepository,
  SqliteEventRepository,
  SqliteRunRepository,
} from "../adapters/persistence/index.js";
import {
  CentralToolRegistry,
  ConstrainedVerificationRunner,
} from "../adapters/tools/index.js";
import { RepositoryEvidence } from "../adapters/tools/repository-evidence.js";
import { GitWorkspaceManager } from "../adapters/workspace/index.js";
import {
  PlannerService,
  WorkerService,
  ReviewerService,
} from "../application/agents/index.js";
import {
  ActiveTaskRegistry,
  SingleConcurrencyTaskRunner,
  StartupReconciler,
  TaskService,
  TaskWorkflow,
} from "../application/tasks/index.js";
import { AuditedTools } from "../application/tasks/audited-tools.js";
import { FactoryConfigSchema, type FactoryConfig } from "../config/index.js";
import type { ModelProvider } from "../ports/index.js";
import { systemClock as clock, systemIds as ids } from "./system.js";

export interface FactoryApplication {
  api: FastifyInstance;
  runner: SingleConcurrencyTaskRunner;
  tasks: SqliteTaskRepository;
  events: SqliteEventRepository;
  service: TaskService;
  start(port?: number): Promise<string>;
  close(): Promise<void>;
}

export async function createFactoryApplication(
  configValue: FactoryConfig,
  providers?: { frontier: ModelProvider; local: ModelProvider },
): Promise<FactoryApplication> {
  const config = FactoryConfigSchema.parse(configValue);
  await mkdir(dirname(config.databasePath), { recursive: true });
  const database = openPersistenceDatabase(config.databasePath);
  try {
    const tasks = new SqliteTaskRepository(database);
    const events = new SqliteEventRepository(database);
    const runs = new SqliteRunRepository(database);
    const models = providers ?? {
      frontier: createOpenAIProvider({
        apiKey: config.providers.frontier.apiKey,
        baseUrl: config.providers.frontier.baseUrl,
        maxRetries: 0,
        capabilities: config.providers.frontier.capabilities,
      }),
      local: createOpenAICompatibleProvider({
        apiKey: config.providers.local.apiKey,
        baseUrl: config.providers.local.baseUrl,
        maxRetries: 0,
        capabilities: config.providers.local.capabilities,
      }),
    };
    const workspace = new GitWorkspaceManager(config.worktreeRoot);
    const cancellations = new ActiveTaskRegistry();
    const pendingTools = new Set<Promise<unknown>>();
    const evidence = new RepositoryEvidence(ids);
    const workflow = new TaskWorkflow({
      tasks,
      events,
      runs,
      workspace,
      clock,
      ids,
      repositoryContext: evidence,
      diffProvider: evidence,
      runtimeFactory: (task) => {
        const frontier = new MeteredProvider(models.frontier);
        const local = new MeteredProvider(models.local);
        const verification = new ConstrainedVerificationRunner({
          policy: task.policy,
          budgets: task.budgets,
          now: () => clock.now(),
          verificationRunId: () => ids.verificationRunId(),
        });
        const registry = new CentralToolRegistry({
          policy: task.policy,
          budgets: task.budgets,
          verificationRunner: verification,
          captureSnapshot: (workspaceToCapture, context) =>
            workspace.captureSnapshot(
              workspaceToCapture,
              task.budgets,
              context,
            ),
        });
        const audited = new AuditedTools(
          registry,
          tasks,
          runs,
          events,
          clock,
          ids,
          pendingTools,
        );
        return {
          roles: config.roles,
          planner: new PlannerService(frontier, clock, {
            model: config.roles.planner.model,
            maxOutputTokens: 4_096,
          }),
          worker: new WorkerService(local, audited, clock, {
            model: config.roles.worker.model,
            maxOutputTokens: 4_096,
          }),
          reviewer: new ReviewerService(frontier, clock, {
            model: config.roles.reviewer.model,
            maxOutputTokens: 4_096,
          }),
          verification,
          takeUsage: (role) =>
            role === "worker" ? local.take(role) : frontier.take(role),
        };
      },
    });
    const runner = new SingleConcurrencyTaskRunner({
      tasks,
      workflow,
      clock,
      ids,
      cancellations,
      onError: () => {
        process.stderr.write(
          "Factory runner failed; inspect task events before restarting\n",
        );
      },
    });
    const service = new TaskService({
      tasks,
      events,
      clock,
      ids,
      cancellations,
      configuration: {
        defaultBudgets: config.defaultBudgets,
        policyFor: (root) =>
          config.repositories.find((repository) => repository.root === root)
            ?.taskPolicy ?? null,
      },
    });
    const recovery = await new StartupReconciler({
      tasks,
      events,
      runs,
      workspace,
      clock,
      ids,
      maxResumeAttempts: config.recovery.maxResumeAttempts,
    }).reconcileInterruptedTasks();
    runner.resume(recovery.resumed);
    const api = createApiServer(service, {
      repositories: () =>
        config.repositories.map((repository) => ({
          root: repository.root,
          allowedTools: repository.taskPolicy.allowedTools,
          verificationCommands: repository.taskPolicy.verificationCommands.map(
            (command) => command.name,
          ),
        })),
    });
    let closed: Promise<void> | undefined;
    return {
      api,
      runner,
      tasks,
      events,
      service,
      start: async (port = config.server.port) => {
        const address = await listenApiServer(api, port);
        runner.start();
        return address;
      },
      close: () => {
        closed ??= (async () => {
          await api.close();
          await runner.shutdown();
          await Promise.allSettled([...pendingTools]);
          database.close();
        })();
        return closed;
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
