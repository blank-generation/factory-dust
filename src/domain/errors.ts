import { z } from "zod";

import { JsonValueSchema } from "./primitives.js";

export const FactoryErrorCodeSchema = z.enum([
  "invalid_input",
  "not_found",
  "conflict",
  "invalid_transition",
  "policy_denied",
  "budget_exhausted",
  "cancelled",
  "timeout",
  "provider_error",
  "malformed_model_output",
  "tool_error",
  "verification_failed",
  "workspace_error",
  "persistence_error",
  "internal_error",
]);

export type FactoryErrorCode = z.infer<typeof FactoryErrorCodeSchema>;

export const FactoryErrorDataSchema = z
  .object({
    code: FactoryErrorCodeSchema,
    message: z.string().min(1).max(10_000),
    retryable: z.boolean(),
    details: JsonValueSchema.nullable(),
  })
  .strict();

export type FactoryErrorData = z.infer<typeof FactoryErrorDataSchema>;

export class FactoryError extends Error {
  readonly code: FactoryErrorCode;
  readonly retryable: boolean;
  readonly details: FactoryErrorData["details"];

  constructor(data: FactoryErrorData, options?: ErrorOptions) {
    const parsed = FactoryErrorDataSchema.parse(data);
    super(parsed.message, options);
    this.name = "FactoryError";
    this.code = parsed.code;
    this.retryable = parsed.retryable;
    this.details = parsed.details;
  }

  toJSON(): FactoryErrorData {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      details: this.details,
    };
  }
}
