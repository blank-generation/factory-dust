import { FactoryError, type JsonValue } from "../../domain/index.js";

export function toolError(
  code:
    | "cancelled"
    | "invalid_input"
    | "policy_denied"
    | "timeout"
    | "tool_error"
    | "verification_failed",
  message: string,
  details: JsonValue = null,
  cause?: unknown,
): FactoryError {
  return new FactoryError(
    { code, message, retryable: false, details },
    cause === undefined ? undefined : { cause },
  );
}
