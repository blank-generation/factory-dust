import { z } from "zod";

import { ToolNameSchema } from "./tools.js";

const SafeRelativePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4_096)
  .refine((value) => !value.startsWith("/") && !value.startsWith("\\"), {
    message: "Policy paths must be relative",
  })
  .refine(
    (value) =>
      !value
        .replaceAll("\\", "/")
        .split("/")
        .some(
          (segment) => segment === ".." || segment === "." || segment === "",
        ),
    { message: "Policy paths must not contain traversal or empty segments" },
  );

const EnvironmentVariableNameSchema = z.string().regex(/^[A-Z_][A-Z0-9_]*$/);

export const VerificationCommandPolicySchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    executable: z
      .string()
      .trim()
      .min(1)
      .max(4_096)
      .refine(
        (value) => value.startsWith("/") || /^[A-Za-z0-9._-]+$/.test(value),
        "Executable must be an absolute path or a bare command name",
      ),
    args: z.array(z.string().max(4_096)).max(100),
    timeoutMs: z.number().int().min(1_000).max(3_600_000),
    inheritEnvironment: z
      .array(z.enum(["HOME", "PATH", "TMPDIR"]))
      .max(3)
      .refine((names) => new Set(names).size === names.length, {
        message: "Inherited environment names must be unique",
      }),
    fixedEnvironment: z.record(
      EnvironmentVariableNameSchema,
      z.string().max(16_384),
    ),
  })
  .strict();

export type VerificationCommandPolicy = z.infer<
  typeof VerificationCommandPolicySchema
>;

export const TaskPolicySnapshotSchema = z
  .object({
    allowedTools: z
      .array(ToolNameSchema)
      .min(1)
      .max(100)
      .refine((names) => new Set(names).size === names.length, {
        message: "Allowed tool names must be unique",
      }),
    readablePaths: z.array(SafeRelativePathSchema).min(1).max(1_000),
    writablePaths: z.array(SafeRelativePathSchema).min(1).max(1_000),
    deniedPaths: z.array(SafeRelativePathSchema).max(1_000),
    writableExtensions: z
      .array(z.string().regex(/^\.[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/))
      .min(1)
      .max(100),
    verificationCommands: z
      .array(VerificationCommandPolicySchema)
      .min(1)
      .max(20),
  })
  .strict()
  .superRefine((policy, context) => {
    const commandNames = new Set<string>();

    for (const [index, command] of policy.verificationCommands.entries()) {
      if (commandNames.has(command.name)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate verification command: ${command.name}`,
          path: ["verificationCommands", index, "name"],
        });
      }
      commandNames.add(command.name);
    }
  });

export type TaskPolicySnapshot = z.infer<typeof TaskPolicySnapshotSchema>;
