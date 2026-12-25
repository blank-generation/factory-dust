import { z } from "zod";

export const TaskStepSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    description: z.string().trim().min(1).max(2_000),
  })
  .strict();

export type TaskStep = z.infer<typeof TaskStepSchema>;

export const TaskPlanSchema = z
  .object({
    summary: z.string().trim().min(1).max(2_000),
    steps: z.array(TaskStepSchema).min(1).max(50),
    acceptanceCriteria: z
      .array(z.string().trim().min(1).max(2_000))
      .min(1)
      .max(50),
  })
  .strict()
  .superRefine((plan, context) => {
    const stepIds = new Set<string>();

    for (const [index, step] of plan.steps.entries()) {
      if (stepIds.has(step.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate step id: ${step.id}`,
          path: ["steps", index, "id"],
        });
      }
      stepIds.add(step.id);
    }
  });

export type TaskPlan = z.infer<typeof TaskPlanSchema>;
