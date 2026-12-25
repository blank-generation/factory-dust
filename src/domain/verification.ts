import { z } from "zod";

import {
  ContentHashSchema,
  IsoTimestampSchema,
  VerificationRunIdSchema,
} from "./primitives.js";

export const VerificationCommandResultSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    exitCode: z.number().int().min(0).max(255).nullable(),
    timedOut: z.boolean(),
    startedAt: IsoTimestampSchema,
    completedAt: IsoTimestampSchema,
    durationMs: z.number().int().nonnegative(),
    stdout: z.string(),
    stderr: z.string(),
    stdoutTruncated: z.boolean(),
    stderrTruncated: z.boolean(),
  })
  .strict();

export type VerificationCommandResult = z.infer<
  typeof VerificationCommandResultSchema
>;

export const VerificationEvidenceSchema = z
  .object({
    id: VerificationRunIdSchema,
    passed: z.boolean(),
    snapshotHash: ContentHashSchema,
    // Up to 20 policy commands plus the orchestrator's snapshot-stability check.
    commands: z.array(VerificationCommandResultSchema).min(1).max(21),
    startedAt: IsoTimestampSchema,
    completedAt: IsoTimestampSchema,
  })
  .strict()
  .superRefine((evidence, context) => {
    const allPassed = evidence.commands.every(
      (command) => command.exitCode === 0 && !command.timedOut,
    );

    if (evidence.passed !== allPassed) {
      context.addIssue({
        code: "custom",
        message: "Verification status must match its command results",
        path: ["passed"],
      });
    }
  });

export type VerificationEvidence = z.infer<typeof VerificationEvidenceSchema>;
