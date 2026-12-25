import { z } from "zod";

import {
  ContentHashSchema,
  GitObjectIdSchema,
  IsoTimestampSchema,
} from "./primitives.js";

export const WorkspaceSchema = z
  .object({
    repositoryRoot: z.string().min(1).max(4_096),
    worktreePath: z.string().min(1).max(4_096),
    branchName: z.string().min(1).max(255),
    baseRef: z.string().min(1).max(1_024),
    baseSha: GitObjectIdSchema,
    preparedAt: IsoTimestampSchema,
  })
  .strict();

export type Workspace = z.infer<typeof WorkspaceSchema>;

export const WorkspaceSnapshotSchema = z
  .object({
    hash: ContentHashSchema,
    capturedAt: IsoTimestampSchema,
  })
  .strict();

export type WorkspaceSnapshot = z.infer<typeof WorkspaceSnapshotSchema>;
