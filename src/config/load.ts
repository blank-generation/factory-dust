import { readFile } from "node:fs/promises";
import { isAbsolute, normalize, resolve } from "node:path";

import type { z } from "zod";

import {
  DEFAULT_PROVIDER_CAPABILITIES,
  FactoryError,
  ProviderCapabilitiesSchema,
  type JsonValue,
  type ProviderCapabilities,
} from "../domain/index.js";

import {
  FactoryConfigSchema,
  FactoryEnvironmentSchema,
  FactoryPolicyFileSchema,
  type FactoryConfig,
  type RepositoryPolicy,
} from "./schema.js";

export type ConfigFileReader = (path: string) => Promise<string>;

interface FrontierPreset {
  baseUrl: string;
  capabilities: ProviderCapabilities;
}

const FRONTIER_PRESETS: Record<string, FrontierPreset> = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    capabilities: DEFAULT_PROVIDER_CAPABILITIES,
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    capabilities: {
      structuredOutput: "json_object",
      reasoningEffort: false,
      maxTokensField: "max_tokens",
    },
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com/v1",
    capabilities: {
      structuredOutput: "json_object",
      reasoningEffort: false,
      maxTokensField: "max_tokens",
    },
  },
  custom: {
    baseUrl: "",
    capabilities: {
      structuredOutput: "json_object",
      reasoningEffort: false,
      maxTokensField: "max_tokens",
    },
  },
};

function resolveFrontierProvider(
  environment: z.infer<typeof FactoryEnvironmentSchema>,
): { baseUrl: string; apiKey: string; capabilities: ProviderCapabilities } {
  const preset = FRONTIER_PRESETS[environment.FRONTIER_PROVIDER];
  if (preset === undefined) {
    throw new FactoryError({
      code: "invalid_input",
      message: "Unknown frontier provider preset",
      retryable: false,
      details: { provider: environment.FRONTIER_PROVIDER },
    });
  }

  const baseUrl =
    environment.FRONTIER_BASE_URL ??
    environment.OPENAI_BASE_URL ??
    (preset.baseUrl === "" ? undefined : preset.baseUrl);
  if (baseUrl === undefined) {
    throw new FactoryError({
      code: "invalid_input",
      message: "FRONTIER_BASE_URL is required for the custom frontier provider",
      retryable: false,
      details: null,
    });
  }

  const apiKey = environment.FRONTIER_API_KEY ?? environment.OPENAI_API_KEY;
  if (apiKey === undefined) {
    throw new FactoryError({
      code: "invalid_input",
      message: "A frontier API key is required",
      retryable: false,
      details: null,
    });
  }

  return {
    baseUrl,
    apiKey,
    capabilities: ProviderCapabilitiesSchema.parse({
      structuredOutput:
        environment.FRONTIER_STRUCTURED_OUTPUT ??
        preset.capabilities.structuredOutput,
      reasoningEffort:
        environment.FRONTIER_REASONING_EFFORT ??
        preset.capabilities.reasoningEffort,
      maxTokensField:
        environment.FRONTIER_MAX_TOKENS_FIELD ??
        preset.capabilities.maxTokensField,
    }),
  };
}

export interface LoadFactoryConfigOptions {
  env: Record<string, string | undefined>;
  cwd: string;
  readFile: ConfigFileReader;
}

function absoluteFrom(cwd: string, value: string): string {
  return normalize(isAbsolute(value) ? value : resolve(cwd, value));
}

function zodDetails(error: z.ZodError): JsonValue {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

function parseOrConfigurationError<T>(
  schema: z.ZodType<T>,
  value: unknown,
  source: string,
): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new FactoryError({
      code: "invalid_input",
      message: `Invalid Factory Dust configuration in ${source}`,
      retryable: false,
      details: { source, issues: zodDetails(result.error) },
    });
  }

  return result.data;
}

export async function loadFactoryConfig(
  options: LoadFactoryConfigOptions,
): Promise<FactoryConfig> {
  const environment = parseOrConfigurationError(
    FactoryEnvironmentSchema,
    options.env,
    "environment",
  );
  const policyFilePath = absoluteFrom(
    options.cwd,
    environment.FACTORY_POLICY_FILE,
  );

  let policyText: string;
  try {
    policyText = await options.readFile(policyFilePath);
  } catch (cause) {
    throw new FactoryError(
      {
        code: "invalid_input",
        message: `Unable to read Factory Dust policy file: ${policyFilePath}`,
        retryable: false,
        details: { policyFilePath },
      },
      { cause },
    );
  }

  let policyValue: unknown;
  try {
    policyValue = JSON.parse(policyText);
  } catch (cause) {
    throw new FactoryError(
      {
        code: "invalid_input",
        message: `Factory Dust policy file is not valid JSON: ${policyFilePath}`,
        retryable: false,
        details: { policyFilePath },
      },
      { cause },
    );
  }

  const policy = parseOrConfigurationError(
    FactoryPolicyFileSchema,
    policyValue,
    policyFilePath,
  );

  return parseOrConfigurationError(
    FactoryConfigSchema,
    {
      server: {
        host: environment.FACTORY_HOST,
        port: environment.FACTORY_PORT,
      },
      databasePath: absoluteFrom(options.cwd, environment.DATABASE_PATH),
      policyFilePath,
      worktreeRoot: policy.worktreeRoot,
      defaultBudgets: policy.defaultBudgets,
      recovery: policy.recovery,
      repositories: policy.repositories,
      providers: {
        local: {
          baseUrl: environment.LOCAL_MODEL_BASE_URL,
          apiKey: environment.LOCAL_MODEL_API_KEY,
          capabilities: DEFAULT_PROVIDER_CAPABILITIES,
        },
        frontier: resolveFrontierProvider(environment),
      },
      roles: {
        planner: { provider: "frontier", model: environment.PLANNER_MODEL },
        worker: { provider: "local", model: environment.LOCAL_WORKER_MODEL },
        reviewer: { provider: "frontier", model: environment.REVIEWER_MODEL },
      },
    },
    "effective configuration",
  );
}

export async function loadFactoryConfigFromProcess(): Promise<FactoryConfig> {
  return loadFactoryConfig({
    env: process.env,
    cwd: process.cwd(),
    readFile: async (path) => readFile(path, "utf8"),
  });
}

export function findRepositoryPolicy(
  config: FactoryConfig,
  repositoryRoot: string,
): RepositoryPolicy | null {
  const normalizedRoot = normalize(repositoryRoot);
  return (
    config.repositories.find((policy) => policy.root === normalizedRoot) ?? null
  );
}
