import { z } from "zod";

import { ContentHashSchema } from "./primitives.js";
import { ReviewResultSchema } from "./review.js";
import { VerificationEvidenceSchema } from "./verification.js";

export const TaskResultSchema = z
  .object({
    workerSummary: z.string().trim().min(1).max(10_000),
    snapshotHash: ContentHashSchema,
    diffHash: ContentHashSchema,
    verification: VerificationEvidenceSchema,
    review: ReviewResultSchema,
  })
  .strict()
  .superRefine((result, context) => {
    if (result.snapshotHash !== result.verification.snapshotHash) {
      context.addIssue({
        code: "custom",
        message:
          "Task result and verification must reference the same snapshot",
        path: ["verification", "snapshotHash"],
      });
    }

    if (!result.verification.passed || !result.review.approved) {
      context.addIssue({
        code: "custom",
        message: "A final task result requires passing verification and review",
      });
    }
  });

export type TaskResult = z.infer<typeof TaskResultSchema>;
