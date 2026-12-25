import { isAbsolute, normalize } from "node:path";

import { z } from "zod";

import {
  DEFAULT_TASK_BUDGETS,
  ProviderCapabilitiesSchema,
  TaskBudgetsSchema,
  TaskPolicySnapshotSchema,
} from "../domain/index.js";

function emptyToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

function isLoopbackUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname;
    return (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

const RequiredEnvironmentStringSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1),
);

const OptionalEnvironmentStringSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).optional(),
);

const OptionalBooleanEnvironmentSchema = z.preprocess(
  emptyToUndefined,
  z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
);

const AbsolutePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4_096)
  .refine(isAbsolute, "Expected an absolute path")
  .transform(normalize);

const LocalModelBaseUrlSchema = z
  .url()
  .refine(isLoopbackUrl, "Local model endpoint must use a loopback hostname");

const OpenAiBaseUrlSchema = z
  .url()
  .refine((value) => new URL(value).protocol === "https:", {
    message: "OpenAI endpoint must use HTTPS",
  });

export const FactoryEnvironmentSchema = z
  .object({
    FACTORY_HOST: z.preprocess(
      emptyToUndefined,
      z.literal("127.0.0.1").default("127.0.0.1"),
    ),
    FACTORY_PORT: z.preprocess(
      (value) => (value === undefined || value === "" ? 4_040 : Number(value)),
      z.number().int().min(1).max(65_535),
    ),
    DATABASE_PATH: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).default("./data/factory.db"),
    ),
    FACTORY_POLICY_FILE: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).default("./factory.policy.json"),
    ),
    LOCAL_MODEL_BASE_URL: z.preprocess(
      emptyToUndefined,
      LocalModelBaseUrlSchema.default("http://127.0.0.1:1234/v1"),
    ),
    LOCAL_MODEL_API_KEY: z.preprocess(
      emptyToUndefined,
      z.string().min(1).default("local"),
    ),
    LOCAL_WORKER_MODEL: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).default("qwen3.5-4b"),
    ),
    OPENAI_BASE_URL: z.preprocess(
      emptyToUndefined,
      OpenAiBaseUrlSchema.optional(),
    ),
    OPENAI_API_KEY: OptionalEnvironmentStringSchema,
    FRONTIER_PROVIDER: z.preprocess(
      emptyToUndefined,
      z.enum(["openai", "deepseek", "anthropic", "custom"]).default("openai"),
    ),
    FRONTIER_BASE_URL: z.preprocess(
      emptyToUndefined,
      OpenAiBaseUrlSchema.optional(),
    ),
    FRONTIER_API_KEY: OptionalEnvironmentStringSchema,
    FRONTIER_STRUCTURED_OUTPUT: z.preprocess(
      emptyToUndefined,
      z.enum(["json_schema", "json_object"]).optional(),
    ),
    FRONTIER_REASONING_EFFORT: OptionalBooleanEnvironmentSchema,
    FRONTIER_MAX_TOKENS_FIELD: z.preprocess(
      emptyToUndefined,
      z.enum(["max_completion_tokens", "max_tokens"]).optional(),
    ),
    PLANNER_MODEL: RequiredEnvironmentStringSchema,
    REVIEWER_MODEL: RequiredEnvironmentStringSchema,
  })
  .strip();

export type FactoryEnvironment = z.infer<typeof FactoryEnvironmentSchema>;

export const RepositoryPolicySchema = z
  .object({
    root: AbsolutePathSchema,
    taskPolicy: TaskPolicySnapshotSchema,
  })
  .strict();

export type RepositoryPolicy = z.infer<typeof RepositoryPolicySchema>;

export const RecoveryPolicySchema = z
  .object({
    maxResumeAttempts: z.number().int().min(0).max(5).default(1),
  })
  .strict();

export type RecoveryPolicy = z.infer<typeof RecoveryPolicySchema>;

export const FactoryPolicyFileSchema = z
  .object({
    version: z.literal(1),
    worktreeRoot: AbsolutePathSchema,
    defaultBudgets: TaskBudgetsSchema.default(DEFAULT_TASK_BUDGETS),
    recovery: RecoveryPolicySchema.default({ maxResumeAttempts: 1 }),
    repositories: z.array(RepositoryPolicySchema).min(1).max(1_000),
  })
  .strict()
  .superRefine((policy, context) => {
    const roots = new Set<string>();

    for (const [index, repository] of policy.repositories.entries()) {
      if (roots.has(repository.root)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate repository root: ${repository.root}`,
          path: ["repositories", index, "root"],
        });
      }
      roots.add(repository.root);
    }
  });

export type FactoryPolicyFile = z.infer<typeof FactoryPolicyFileSchema>;

const ModelRoleConfigSchema = z
  .object({
    provider: z.enum(["local", "frontier"]),
    model: z.string().trim().min(1).max(255),
  })
  .strict();

const ProviderConfigSchema = z
  .object({
    baseUrl: z.url(),
    apiKey: z.string().min(1),
    capabilities: ProviderCapabilitiesSchema,
  })
  .strict();

export const FactoryConfigSchema = z
  .object({
    server: z
      .object({
        host: z.literal("127.0.0.1"),
        port: z.number().int().min(1).max(65_535),
      })
      .strict(),
    databasePath: AbsolutePathSchema,
    policyFilePath: AbsolutePathSchema,
    worktreeRoot: AbsolutePathSchema,
    defaultBudgets: TaskBudgetsSchema,
    recovery: RecoveryPolicySchema.default({ maxResumeAttempts: 1 }),
    repositories: z.array(RepositoryPolicySchema).min(1),
    providers: z
      .object({
        local: ProviderConfigSchema.extend({
          baseUrl: LocalModelBaseUrlSchema,
        }),
        frontier: ProviderConfigSchema.extend({
          baseUrl: OpenAiBaseUrlSchema,
        }),
      })
      .strict(),
    roles: z
      .object({
        planner: ModelRoleConfigSchema.extend({
          provider: z.literal("frontier"),
        }),
        worker: ModelRoleConfigSchema.extend({ provider: z.literal("local") }),
        reviewer: ModelRoleConfigSchema.extend({
          provider: z.literal("frontier"),
        }),
      })
      .strict(),
  })
  .strict();

export type FactoryConfig = z.infer<typeof FactoryConfigSchema>;
