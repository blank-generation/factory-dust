export * from "./database.js";
export * from "./event-repository.js";
export * from "./run-repository.js";
export * from "./schema.js";
export * from "./task-repository.js";

import type {
  EventRepository,
  RunRepository,
  TaskRepository,
} from "../../ports/persistence.js";
import type { PersistenceDatabase } from "./database.js";
import { SqliteEventRepository } from "./event-repository.js";
import { SqliteRunRepository } from "./run-repository.js";
import { SqliteTaskRepository } from "./task-repository.js";

export interface PersistenceRepositories {
  taskRepository: TaskRepository;
  eventRepository: EventRepository;
  runRepository: RunRepository;
}

export function createPersistenceRepositories(
  database: PersistenceDatabase,
): PersistenceRepositories {
  return {
    taskRepository: new SqliteTaskRepository(database),
    eventRepository: new SqliteEventRepository(database),
    runRepository: new SqliteRunRepository(database),
  };
}
