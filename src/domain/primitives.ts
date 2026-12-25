import { z } from "zod";

export const JsonValueSchema = z.json();
export type JsonValue = z.infer<typeof JsonValueSchema>;

export const IsoTimestampSchema = z.iso.datetime({ precision: 3 });
export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;

export const GitObjectIdSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Expected a Git SHA");
export type GitObjectId = z.infer<typeof GitObjectIdSchema>;

export const ContentHashSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "Expected a SHA-256 hash");
export type ContentHash = z.infer<typeof ContentHashSchema>;

export const TaskIdSchema = z
  .string()
  .min(7)
  .max(128)
  .regex(/^task_[A-Za-z0-9][A-Za-z0-9_-]*$/)
  .brand("TaskId");
export type TaskId = z.infer<typeof TaskIdSchema>;

export const EventIdSchema = z
  .string()
  .min(8)
  .max(128)
  .regex(/^event_[A-Za-z0-9][A-Za-z0-9_-]*$/)
  .brand("EventId");
export type EventId = z.infer<typeof EventIdSchema>;

export const AgentRunIdSchema = z
  .string()
  .min(6)
  .max(128)
  .regex(/^run_[A-Za-z0-9][A-Za-z0-9_-]*$/)
  .brand("AgentRunId");
export type AgentRunId = z.infer<typeof AgentRunIdSchema>;

export const ToolCallIdSchema = z
  .string()
  .min(7)
  .max(128)
  .regex(/^tool_[A-Za-z0-9][A-Za-z0-9_-]*$/)
  .brand("ToolCallId");
export type ToolCallId = z.infer<typeof ToolCallIdSchema>;

export const VerificationRunIdSchema = z
  .string()
  .min(15)
  .max(128)
  .regex(/^verification_[A-Za-z0-9][A-Za-z0-9_-]*$/)
  .brand("VerificationRunId");
export type VerificationRunId = z.infer<typeof VerificationRunIdSchema>;
