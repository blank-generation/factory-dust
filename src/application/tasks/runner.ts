import { FactoryError, type JsonValue, type Task } from "../../domain/index.js";
import type { Clock, IdGenerator, TaskRepository } from "../../ports/index.js";

import type { ActiveTaskCancellation } from "./ports.js";
import type { TaskResumeEntry } from "./reconciler.js";
import type { TaskResumeState, TaskWorkflowRunner } from "./workflow.js";

export interface SingleConcurrencyTaskRunnerOptions {
  tasks: TaskRepository;
  workflow: TaskWorkflowRunner;
  clock: Clock;
  ids: IdGenerator;
  cancellations: ActiveTaskCancellation;
  onError?: (error: unknown) => void;
}

export class SingleConcurrencyTaskRunner {
  readonly #tasks: TaskRepository;
  readonly #workflow: TaskWorkflowRunner;
  readonly #clock: Clock;
  readonly #ids: IdGenerator;
  readonly #cancellations: ActiveTaskCancellation;
  readonly #onError: (error: unknown) => void;
  #timer: ReturnType<typeof setInterval> | undefined;
  #draining = false;
  #busy = false;
  #stopped = false;
  #controller: AbortController | undefined;
  #idle: (() => void)[] = [];
  readonly #resumes: TaskResumeEntry[] = [];

  constructor(options: SingleConcurrencyTaskRunnerOptions) {
    this.#tasks = options.tasks;
    this.#workflow = options.workflow;
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#cancellations = options.cancellations;
    this.#onError = options.onError ?? (() => undefined);
  }

  /** Schedules reconciled tasks to resume, in order, before queued tasks. */
  resume(entries: readonly TaskResumeEntry[]): void {
    this.#resumes.push(...entries);
  }

  async runNext(): Promise<boolean> {
    if (this.#busy || this.#stopped) return false;
    this.#busy = true;
    try {
      const resumed = await this.#nextResumed();
      if (resumed !== null) {
        await this.#execute(
          resumed.task,
          resumed.entry.remainingMs,
          resumed.entry.state,
        );
        return true;
      }

      const next = await this.#tasks.findNextQueued();
      if (next === null) return false;

      if (next.cancellationRequestedAt !== null) {
        await this.#transition(next, "cancelled", "task.cancelled", {
          reason: "cancellation_requested",
        });
        return true;
      }

      const claimed = await this.#claim(next);
      if (claimed === null) return true;

      await this.#execute(claimed, claimed.budgets.taskTimeoutMs);
      return true;
    } finally {
      this.#busy = false;
      for (const resolve of this.#idle.splice(0)) resolve();
    }
  }

  async drain(): Promise<void> {
    let more = true;
    while (more) {
      more = await this.runNext();
    }
  }

  start(intervalMs = 250): void {
    if (this.#timer !== undefined) return;
    this.#stopped = false;
    this.#timer = setInterval(() => {
      void this.#tick();
    }, intervalMs);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async shutdown(): Promise<void> {
    this.stop();
    this.#controller?.abort();
    if (this.#busy)
      await new Promise<void>((resolve) => {
        this.#idle.push(resolve);
      });
  }

  async #tick(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      await this.drain();
    } catch (error) {
      this.#onError(error);
    } finally {
      this.#draining = false;
    }
  }

  async #nextResumed(): Promise<{
    task: Task;
    entry: TaskResumeEntry;
  } | null> {
    for (;;) {
      const entry = this.#resumes.shift();
      if (entry === undefined) return null;
      const task = await this.#tasks.findById(entry.taskId);
      if (task?.status === entry.status) return { task, entry };
    }
  }

  async #execute(
    task: Task,
    timeoutMs: number,
    resume?: TaskResumeState,
  ): Promise<void> {
    const controller = new AbortController();
    this.#controller = controller;
    this.#cancellations.register(task.id, controller);
    const deadlineAt = new Date(
      Date.parse(this.#clock.now()) + timeoutMs,
    ).toISOString();
    try {
      const latest = await this.#tasks.findById(task.id);
      if (latest?.cancellationRequestedAt) controller.abort();
      await this.#workflow.run(task, {
        deadlineAt,
        signal: controller.signal,
        ...(resume === undefined ? {} : { resume }),
      });
    } finally {
      this.#cancellations.unregister(task.id);
      this.#controller = undefined;
    }
  }

  async #claim(task: Task): Promise<Task | null> {
    try {
      return await this.#transition(task, "preparing", "task.claimed", null);
    } catch (error) {
      if (error instanceof FactoryError && error.code === "conflict") {
        return null;
      }
      throw error;
    }
  }

  async #transition(
    task: Task,
    nextStatus: Task["status"],
    type: "task.claimed" | "task.cancelled",
    payload: JsonValue,
  ): Promise<Task> {
    const updatedAt = this.#clock.now();
    return this.#tasks.transition({
      taskId: task.id,
      expectedStatus: "queued",
      nextStatus,
      updatedAt,
      mutation: {},
      event: {
        id: this.#ids.eventId(),
        taskId: task.id,
        type,
        actor: "system",
        agentRunId: null,
        revision: task.revisionCount,
        occurredAt: updatedAt,
        payload,
      },
    });
  }
}
