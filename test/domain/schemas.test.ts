import { describe, expect, it } from "vitest";

import {
  EventIdSchema,
  FactoryError,
  FactoryEventSchema,
  JsonValueSchema,
  ReviewResultSchema,
  TaskPlanSchema,
  TaskResultSchema,
  TaskSchema,
  VerificationEvidenceSchema,
} from "../../src/domain/index.js";

import {
  DIFF_HASH,
  NOW,
  SNAPSHOT_HASH,
  approvedReview,
  passingVerification,
  queuedTask,
} from "../fixtures/domain.js";

describe("domain schemas", () => {
  it("accepts JSON and rejects non-JSON values", () => {
    expect(JsonValueSchema.parse({ nested: [true, null, 3] })).toEqual({
      nested: [true, null, 3],
    });
    expect(JsonValueSchema.safeParse({ date: new Date() }).success).toBe(false);
    expect(JsonValueSchema.safeParse({ missing: undefined }).success).toBe(
      false,
    );
  });

  it("requires entity-specific ID prefixes", () => {
    expect(EventIdSchema.parse("event_01")).toBe("event_01");
    expect(EventIdSchema.safeParse("task_01").success).toBe(false);
  });

  it("rejects duplicate plan step IDs and model-added fields", () => {
    const duplicatePlan = {
      summary: "Implement the task",
      steps: [
        { id: "inspect", description: "Inspect files" },
        { id: "inspect", description: "Inspect them again" },
      ],
      acceptanceCriteria: ["Tests pass"],
    };

    expect(TaskPlanSchema.safeParse(duplicatePlan).success).toBe(false);
    expect(
      TaskPlanSchema.safeParse({
        ...duplicatePlan,
        steps: duplicatePlan.steps.slice(0, 1),
        allowedTools: ["shell"],
      }).success,
    ).toBe(false);
  });

  it("requires actionable issues when a review rejects work", () => {
    expect(
      ReviewResultSchema.safeParse({
        approved: false,
        issues: [],
        summary: "Rejected",
      }).success,
    ).toBe(false);
  });

  it("does not approve major or critical review issues", () => {
    expect(
      ReviewResultSchema.safeParse({
        approved: true,
        issues: [
          {
            severity: "major",
            description: "A required check is missing",
            suggestedFix: null,
          },
        ],
        summary: "Approved incorrectly",
      }).success,
    ).toBe(false);
  });

  it("derives verification success from command outcomes", () => {
    const evidence = passingVerification();
    expect(
      VerificationEvidenceSchema.safeParse({
        ...evidence,
        commands: [{ ...evidence.commands[0], exitCode: 1 }],
      }).success,
    ).toBe(false);
  });

  it("requires final result evidence for the same snapshot", () => {
    expect(
      TaskResultSchema.safeParse({
        workerSummary: "Implemented and tested.",
        snapshotHash: "c".repeat(64),
        diffHash: DIFF_HASH,
        verification: passingVerification(),
        review: approvedReview(),
      }).success,
    ).toBe(false);
  });

  it("only permits a final result on completed tasks", () => {
    const task = queuedTask();
    const result = {
      workerSummary: "Implemented and tested.",
      snapshotHash: SNAPSHOT_HASH,
      diffHash: DIFF_HASH,
      verification: passingVerification(),
      review: approvedReview(),
    };

    expect(TaskSchema.safeParse({ ...task, result }).success).toBe(false);
    expect(
      TaskSchema.parse({ ...task, status: "completed", result }).result,
    ).toEqual(result);
  });

  it("requires failure details for failed tasks", () => {
    expect(
      TaskSchema.safeParse({ ...queuedTask(), status: "failed" }).success,
    ).toBe(false);
  });

  it("requires persisted events to have positive sequence numbers", () => {
    const event = {
      id: "event_01",
      taskId: "task_01",
      type: "task.created",
      actor: "operator",
      agentRunId: null,
      revision: 0,
      occurredAt: NOW,
      payload: null,
      sequence: 0,
    };

    expect(FactoryEventSchema.safeParse(event).success).toBe(false);
    expect(FactoryEventSchema.parse({ ...event, sequence: 1 }).sequence).toBe(
      1,
    );
  });

  it("serializes typed errors without losing details", () => {
    const error = new FactoryError({
      code: "policy_denied",
      message: "Tool is not allowed",
      retryable: false,
      details: { tool: "shell" },
    });

    expect(error.toJSON()).toEqual({
      code: "policy_denied",
      message: "Tool is not allowed",
      retryable: false,
      details: { tool: "shell" },
    });
  });
});
