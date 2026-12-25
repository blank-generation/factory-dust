import {
  DEFAULT_TASK_BUDGETS,
  ReviewResultSchema,
  TaskSchema,
  VerificationEvidenceSchema,
  type ReviewResult,
  type Task,
  type VerificationEvidence,
} from "../../src/domain/index.js";

export const NOW = "2026-09-26T12:00:00.000Z";
export const LATER = "2026-09-26T12:00:01.000Z";
export const SNAPSHOT_HASH = "a".repeat(64);
export const DIFF_HASH = "b".repeat(64);

export function approvedReview(): ReviewResult {
  return ReviewResultSchema.parse({
    approved: true,
    issues: [],
    summary: "All acceptance criteria are satisfied.",
  });
}

export function passingVerification(): VerificationEvidence {
  return VerificationEvidenceSchema.parse({
    id: "verification_01",
    passed: true,
    snapshotHash: SNAPSHOT_HASH,
    commands: [
      {
        name: "test",
        exitCode: 0,
        timedOut: false,
        startedAt: NOW,
        completedAt: LATER,
        durationMs: 1_000,
        stdout: "passed",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      },
    ],
    startedAt: NOW,
    completedAt: LATER,
  });
}

export function queuedTask(): Task {
  return TaskSchema.parse({
    id: "task_01",
    objective: "Add one validated field.",
    repositoryRoot: "/workspace/repository",
    baseRef: "main",
    policy: {
      allowedTools: [
        "read_file",
        "write_file",
        "search_files",
        "run_verification",
        "git_diff",
      ],
      readablePaths: ["src", "test"],
      writablePaths: ["src", "test"],
      deniedPaths: [".env", ".git"],
      writableExtensions: [".ts", ".json"],
      verificationCommands: [
        {
          name: "test",
          executable: "pnpm",
          args: ["test"],
          timeoutMs: 120_000,
          inheritEnvironment: ["HOME", "PATH", "TMPDIR"],
          fixedEnvironment: { CI: "1" },
        },
      ],
    },
    status: "queued",
    plan: null,
    workspace: null,
    revisionCount: 0,
    budgets: DEFAULT_TASK_BUDGETS,
    result: null,
    failure: null,
    cancellationRequestedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  });
}
