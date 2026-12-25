import { FactoryError } from "../../domain/index.js";

interface ErrorWithCode {
  code?: unknown;
}

export function invalidPersistenceInput(message: string): FactoryError {
  return new FactoryError({
    code: "invalid_input",
    message,
    retryable: false,
    details: null,
  });
}

export function invalidPersistedData(
  entity: string,
  cause: unknown,
): FactoryError {
  return new FactoryError(
    {
      code: "persistence_error",
      message: `Invalid persisted ${entity}`,
      retryable: false,
      details: null,
    },
    { cause },
  );
}

export function mapPersistenceError(
  error: unknown,
  operation: string,
): FactoryError {
  if (error instanceof FactoryError) {
    return error;
  }

  const code = (error as ErrorWithCode | null)?.code;
  if (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) {
    return new FactoryError(
      {
        code: "conflict",
        message: `Persistence conflict while attempting to ${operation}`,
        retryable: false,
        details: { sqliteCode: code },
      },
      { cause: error },
    );
  }

  const retryable = code === "SQLITE_BUSY" || code === "SQLITE_LOCKED";
  return new FactoryError(
    {
      code: "persistence_error",
      message: `Failed to ${operation}`,
      retryable,
      details: typeof code === "string" ? { sqliteCode: code } : null,
    },
    { cause: error },
  );
}
