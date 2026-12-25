import type { z } from "zod";

import { invalidPersistedData, invalidPersistenceInput } from "./errors.js";

export function parseInput<T>(
  schema: z.ZodType<T>,
  value: unknown,
  entity: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw invalidPersistenceInput(`Invalid ${entity}`);
  }
  return result.data;
}

export function parsePersisted<T>(
  schema: z.ZodType<T>,
  value: unknown,
  entity: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw invalidPersistedData(entity, result.error);
  }
  return result.data;
}

export function parsePersistedJson<T>(
  schema: z.ZodType<T>,
  value: string,
  entity: string,
): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch (error) {
    throw invalidPersistedData(entity, error);
  }
  return parsePersisted(schema, parsed, entity);
}

export function serializeJson(value: unknown): string {
  return JSON.stringify(value);
}
