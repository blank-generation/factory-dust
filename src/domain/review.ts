import { z } from "zod";

export const ReviewIssueSeveritySchema = z.enum(["minor", "major", "critical"]);
export type ReviewIssueSeverity = z.infer<typeof ReviewIssueSeveritySchema>;

export const ReviewIssueSchema = z
  .object({
    severity: ReviewIssueSeveritySchema,
    description: z.string().trim().min(1).max(4_000),
    suggestedFix: z.string().trim().min(1).max(4_000).nullable(),
  })
  .strict();

export type ReviewIssue = z.infer<typeof ReviewIssueSchema>;

export const ReviewResultSchema = z
  .object({
    approved: z.boolean(),
    issues: z.array(ReviewIssueSchema).max(100),
    summary: z.string().trim().min(1).max(4_000),
  })
  .strict()
  .superRefine((review, context) => {
    if (!review.approved && review.issues.length === 0) {
      context.addIssue({
        code: "custom",
        message: "A rejected review must include at least one issue",
        path: ["issues"],
      });
    }

    if (
      review.approved &&
      review.issues.some((issue) => issue.severity !== "minor")
    ) {
      context.addIssue({
        code: "custom",
        message: "An approved review cannot include major or critical issues",
        path: ["issues"],
      });
    }
  });

export type ReviewResult = z.infer<typeof ReviewResultSchema>;
