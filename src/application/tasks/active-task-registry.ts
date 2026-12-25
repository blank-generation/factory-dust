import type { TaskId } from "../../domain/index.js";

import type { ActiveTaskCancellation } from "./ports.js";

export class ActiveTaskRegistry implements ActiveTaskCancellation {
  readonly #controllers = new Map<TaskId, AbortController>();

  register(taskId: TaskId, controller: AbortController): void {
    this.#controllers.set(taskId, controller);
  }

  unregister(taskId: TaskId): void {
    this.#controllers.delete(taskId);
  }

  abort(taskId: TaskId): void {
    this.#controllers.get(taskId)?.abort();
  }
}
