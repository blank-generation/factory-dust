import { normalize } from "node:path";

import { z } from "zod";

import {
  FactoryError,
  TaskBudgetsSchema,
  TaskSchema,
  type Task,
  type TaskId,
  type TaskPolicySnapshot,
} from "../../domain/index.js";
import type {
  Clock,
  EventPage,
  EventRepository,
  IdGenerator,
  TaskRepository,
} from "../../ports/index.js";

import type { ActiveTaskCancellation, TaskConfiguration } from "./ports.js";

const CreateTaskInputSchema = z
  .object({
    objective: z.string().trim().min(1).max(20_000),
    repositoryRoot: z.string().trim().min(1).max(4_096),
    baseRef: z.string().trim().min(1).max(1_024).default("HEAD"),
    budgets: TaskBudgetsSchema.optional(),
  })
  .strict();

export type CreateTaskInput = z.input<typeof CreateTaskInputSchema>;

const ListEventsInputSchema = z
  .object({
    taskId: z.string(),
    afterSequence: z.number().int().nonnegative().nullable().default(null),
    limit: z.number().int().min(1).max(1_000).default(100),
  })
  .strict();

export type ListEventsInput = z.input<typeof ListEventsInputSchema>;

export interface TaskServiceOptions {
  tasks: TaskRepository;
  events: EventRepository;
  clock: Clock;
  ids: IdGenerator;
  configuration: TaskConfiguration;
  cancellations?: ActiveTaskCancellation;
}

function notFound(taskId: TaskId): FactoryError {
  return new FactoryError({
    code: "not_found",
    message: `Task not found: ${taskId}`,
    retryable: false,
    details: { taskId },
  });
}

export class TaskService {
  readonly #tasks: TaskRepository;
  readonly #events: EventRepository;
  readonly #clock: Clock;
  readonly #ids: IdGenerator;
  readonly #configuration: TaskConfiguration;
  readonly #cancellations: ActiveTaskCancellation | undefined;

  constructor(options: TaskServiceOptions) {
    this.#tasks = options.tasks;
    this.#events = options.events;
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#configuration = options.configuration;
    this.#cancellations = options.cancellations;
  }

  async createTask(input: CreateTaskInput): Promise<Task> {
    const parsed = CreateTaskInputSchema.parse(input);
    const repositoryRoot = normalize(parsed.repositoryRoot);
    const policy: TaskPolicySnapshot | null =
      this.#configuration.policyFor(repositoryRoot);
    if (policy === null) {
      throw new FactoryError({
        code: "invalid_input",
        message: `Repository is not allowlisted: ${repositoryRoot}`,
        retryable: false,
        details: { repositoryRoot },
      });
    }

    const now = this.#clock.now();
    const task = TaskSchema.parse({
      id: this.#ids.taskId(),
      objective: parsed.objective,
      repositoryRoot,
      baseRef: parsed.baseRef,
      policy,
      status: "queued",
      plan: null,
      workspace: null,
      revisionCount: 0,
      budgets: parsed.budgets ?? this.#configuration.defaultBudgets,
      result: null,
      failure: null,
      cancellationRequestedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    await this.#tasks.create(task, {
      id: this.#ids.eventId(),
      taskId: task.id,
      type: "task.created",
      actor: "system",
      agentRunId: null,
      revision: 0,
      occurredAt: now,
      payload: { repositoryRoot, baseRef: task.baseRef },
    });
    return task;
  }

  async listTasks(limit = 50): Promise<Task[]> {
    const parsed = z.number().int().min(1).max(200).parse(limit);
    return this.#tasks.listRecent(parsed);
  }

  async getTask(taskId: TaskId): Promise<Task> {
    const task = await this.#tasks.findById(taskId);
    if (task === null) throw notFound(taskId);
    return task;
  }

  async listEvents(input: ListEventsInput): Promise<EventPage> {
    const parsed = ListEventsInputSchema.parse(input);
    const taskId = parsed.taskId as TaskId;
    const task = await this.#tasks.findById(taskId);
    if (task === null) throw notFound(taskId);
    return this.#events.listForTask(taskId, parsed.afterSequence, parsed.limit);
  }

  async cancelTask(taskId: TaskId): Promise<Task> {
    const task = await this.#tasks.findById(taskId);
    if (task === null) throw notFound(taskId);
    if (task.cancellationRequestedAt !== null) {
      this.#cancellations?.abort(taskId);
      return task;
    }

    const requestedAt = this.#clock.now();
    const updated = await this.#tasks.requestCancellation({
      taskId,
      requestedAt,
      event: {
        id: this.#ids.eventId(),
        taskId,
        type: "task.cancel_requested",
        actor: "operator",
        agentRunId: null,
        revision: task.revisionCount,
        occurredAt: requestedAt,
        payload: null,
      },
    });
    this.#cancellations?.abort(taskId);
    return updated;
  }
}
