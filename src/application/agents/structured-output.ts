import type { JsonValue } from "../../domain/index.js";

export const TASK_PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 2_000 },
    steps: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: {
        type: "object",
        properties: {
          id: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,63}$" },
          description: { type: "string", minLength: 1, maxLength: 2_000 },
        },
        required: ["id", "description"],
        additionalProperties: false,
      },
    },
    acceptanceCriteria: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: { type: "string", minLength: 1, maxLength: 2_000 },
    },
  },
  required: ["summary", "steps", "acceptanceCriteria"],
  additionalProperties: false,
} satisfies JsonValue;

export const WORKER_COMPLETION_JSON_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 10_000 },
  },
  required: ["summary"],
  additionalProperties: false,
} satisfies JsonValue;

export const REVIEW_RESULT_JSON_SCHEMA = {
  type: "object",
  properties: {
    approved: { type: "boolean" },
    issues: {
      type: "array",
      maxItems: 100,
      items: {
        type: "object",
        properties: {
          severity: { type: "string", enum: ["minor", "major", "critical"] },
          description: { type: "string", minLength: 1, maxLength: 4_000 },
          suggestedFix: {
            anyOf: [
              { type: "string", minLength: 1, maxLength: 4_000 },
              { type: "null" },
            ],
          },
        },
        required: ["severity", "description", "suggestedFix"],
        additionalProperties: false,
      },
    },
    summary: { type: "string", minLength: 1, maxLength: 4_000 },
  },
  required: ["approved", "issues", "summary"],
  additionalProperties: false,
} satisfies JsonValue;
