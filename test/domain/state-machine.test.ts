import { describe, expect, it } from "vitest";

import {
  TASK_TRANSITIONS,
  TaskStatusSchema,
  assertTaskTransition,
  canTransitionTask,
  isTerminalTaskStatus,
} from "../../src/domain/index.js";

describe("task state machine", () => {
  it("defines transitions for every status", () => {
    expect(Object.keys(TASK_TRANSITIONS).sort()).toEqual(
      [...TaskStatusSchema.options].sort(),
    );
  });

  it("accepts exactly the declared transition matrix", () => {
    for (const from of TaskStatusSchema.options) {
      for (const to of TaskStatusSchema.options) {
        const expected = (TASK_TRANSITIONS[from] as readonly string[]).includes(
          to,
        );
        expect(canTransitionTask(from, to)).toBe(expected);

        if (expected) {
          expect(() => {
            assertTaskTransition(from, to);
          }).not.toThrow();
        } else {
          expect(() => {
            assertTaskTransition(from, to);
          }).toThrow(`Task cannot transition from ${from} to ${to}`);
        }
      }
    }
  });

  it("does not allow transitions out of terminal states", () => {
    for (const status of TaskStatusSchema.options) {
      if (isTerminalTaskStatus(status)) {
        expect(TASK_TRANSITIONS[status]).toHaveLength(0);
      }
    }
  });
});
