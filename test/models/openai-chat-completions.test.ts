import { APIConnectionTimeoutError, APIError, APIUserAbortError } from "openai";
import { describe, expect, it, vi } from "vitest";

import {
  OpenAIChatCompletionsProvider,
  type ChatCompletionsTransport,
} from "../../src/adapters/models/openai-chat-completions.js";
import { FactoryError, type ModelRequest } from "../../src/domain/index.js";

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    role: "worker",
    model: "qwen3.5-4b",
    messages: [{ role: "user", content: "Inspect the repository" }],
    tools: [],
    structuredOutput: null,
    temperature: 0,
    maxOutputTokens: 1_000,
    reasoning: "disabled",
    ...overrides,
  };
}

function completion(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "chatcmpl-1",
    model: "qwen3.5-4b",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: "Complete",
          refusal: null,
        },
      },
    ],
    ...overrides,
  };
}

function mockProvider(result: unknown): {
  provider: OpenAIChatCompletionsProvider;
  create: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn().mockResolvedValue(result);
  const transport: ChatCompletionsTransport = { create };
  return { provider: new OpenAIChatCompletionsProvider(transport), create };
}

const activeContext = { signal: new AbortController().signal };

async function expectFactoryError(
  promise: Promise<unknown>,
  code: FactoryError["code"],
  retryable: boolean,
): Promise<FactoryError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FactoryError);
    const factoryError = error as FactoryError;
    expect(factoryError.code).toBe(code);
    expect(factoryError.retryable).toBe(retryable);
    return factoryError;
  }
  throw new Error("Expected a FactoryError");
}

describe("OpenAI Chat Completions model provider", () => {
  it("maps strict structured output and disabled reasoning", async () => {
    const { provider, create } = mockProvider(
      completion({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: '{"summary":"Done"}',
              refusal: null,
            },
          },
        ],
      }),
    );

    await provider.generate(
      request({
        structuredOutput: {
          name: "task_plan",
          schema: {
            type: "object",
            properties: { summary: { type: "string" } },
            required: ["summary"],
            additionalProperties: false,
          },
        },
      }),
      activeContext,
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "qwen3.5-4b",
        reasoning_effort: "none",
        max_completion_tokens: 1_000,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "task_plan",
            schema: {
              type: "object",
              properties: { summary: { type: "string" } },
              required: ["summary"],
              additionalProperties: false,
            },
            strict: true,
          },
        },
      }),
      { signal: activeContext.signal },
    );
  });

  it("uses JSON-object mode without OpenAI-only fields for compatible providers", async () => {
    const create = vi.fn().mockResolvedValue(
      completion({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: '{"summary":"Done"}',
              refusal: null,
            },
          },
        ],
      }),
    );
    const provider = new OpenAIChatCompletionsProvider(
      { create },
      {
        structuredOutput: "json_object",
        reasoningEffort: false,
        maxTokensField: "max_tokens",
      },
    );

    await provider.generate(
      request({
        tools: [
          {
            name: "read_file",
            description: "Read a file",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
              additionalProperties: false,
            },
          },
        ],
        structuredOutput: {
          name: "task_plan",
          schema: {
            type: "object",
            properties: { summary: { type: "string" } },
          },
        },
      }),
      activeContext,
    );

    const sent = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      max_tokens: 1_000,
      response_format: { type: "json_object" },
    });
    expect(sent).not.toHaveProperty("reasoning_effort");
    expect(sent).not.toHaveProperty("max_completion_tokens");
    const tools = sent.tools as { function: Record<string, unknown> }[];
    expect(tools[0]?.function).not.toHaveProperty("strict");
    const messages = sent.messages as { role: string; content: string }[];
    expect(messages.at(-1)?.content).toContain("JSON");
  });

  it("round-trips tools, call IDs, encoded arguments, and tool results", async () => {
    const { provider, create } = mockProvider(
      completion({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              refusal: null,
              tool_calls: [
                {
                  id: "call-2",
                  type: "function",
                  function: {
                    name: "read_file",
                    arguments: '{"path":"src/index.ts"}',
                  },
                },
              ],
            },
          },
        ],
      }),
    );

    const response = await provider.generate(
      request({
        messages: [
          { role: "user", content: "Read it" },
          {
            role: "assistant",
            content: null,
            toolCalls: [
              {
                id: "call-1",
                name: "read_file",
                argumentsJson: '{"path":"README.md"}',
              },
            ],
          },
          {
            role: "tool",
            toolCallId: "call-1",
            content: '{"text":"Factory"}',
          },
        ],
        tools: [
          {
            name: "read_file",
            description: "Read one workspace file",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
              additionalProperties: false,
            },
          },
        ],
      }),
      activeContext,
    );

    expect(response.toolCalls).toEqual([
      {
        id: "call-2",
        name: "read_file",
        argumentsJson: '{"path":"src/index.ts"}',
      },
    ]);
    const outbound = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(outbound.messages).toEqual([
      { role: "user", content: "Read it" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: {
              name: "read_file",
              arguments: '{"path":"README.md"}',
            },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call-1",
        content: '{"text":"Factory"}',
      },
    ]);
    expect(outbound.tools).toEqual([
      {
        type: "function",
        function: {
          name: "read_file",
          description: "Read one workspace file",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
            additionalProperties: false,
          },
          strict: true,
        },
      },
    ]);
  });

  it("normalizes usage including reasoning tokens and preserves raw JSON", async () => {
    const raw = completion({
      usage: {
        prompt_tokens: 21,
        completion_tokens: 13,
        total_tokens: 34,
        completion_tokens_details: { reasoning_tokens: 8 },
      },
    });
    const { provider } = mockProvider(raw);

    const response = await provider.generate(request(), activeContext);

    expect(response.usage).toEqual({
      inputTokens: 21,
      outputTokens: 13,
      reasoningTokens: 8,
    });
    expect(response.raw).toEqual(raw);
  });

  it("normalizes refusals and length truncation", async () => {
    const refusalProvider = mockProvider(
      completion({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: null,
              refusal: "I cannot help with that",
            },
          },
        ],
      }),
    ).provider;
    const lengthProvider = mockProvider(
      completion({
        choices: [
          {
            finish_reason: "length",
            message: { role: "assistant", content: "Partial", refusal: null },
          },
        ],
      }),
    ).provider;

    await expect(
      refusalProvider.generate(request(), activeContext),
    ).resolves.toMatchObject({
      finishReason: "refusal",
      content: "I cannot help with that",
    });
    await expect(
      lengthProvider.generate(request(), activeContext),
    ).resolves.toMatchObject({ finishReason: "length", content: "Partial" });
  });

  it.each([
    [
      "empty stop",
      completion({
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: "  ", refusal: null },
          },
        ],
      }),
    ],
    ["missing choices", completion({ choices: [] })],
    [
      "invalid arguments",
      completion({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              refusal: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "read_file", arguments: "{" },
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      "missing call ID",
      completion({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              refusal: null,
              tool_calls: [
                {
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      "inconsistent finish",
      completion({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: "Done",
              refusal: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "read_file", arguments: "{}" },
                },
              ],
            },
          },
        ],
      }),
    ],
  ])("rejects malformed provider output: %s", async (_name, result) => {
    const { provider } = mockProvider(result);
    await expectFactoryError(
      provider.generate(request(), activeContext),
      "malformed_model_output",
      false,
    );
  });

  it("normalizes SDK timeouts", async () => {
    const create = vi
      .fn()
      .mockRejectedValue(new APIConnectionTimeoutError({ message: "late" }));
    const provider = new OpenAIChatCompletionsProvider({ create });

    await expectFactoryError(
      provider.generate(request(), activeContext),
      "timeout",
      true,
    );
  });

  it("passes the abort signal and normalizes SDK cancellation", async () => {
    const controller = new AbortController();
    const create = vi
      .fn()
      .mockImplementation(
        (
          _request: unknown,
          options: { signal: AbortSignal },
        ): Promise<never> => {
          expect(options.signal).toBe(controller.signal);
          return Promise.reject(new APIUserAbortError());
        },
      );
    const provider = new OpenAIChatCompletionsProvider({ create });

    await expectFactoryError(
      provider.generate(request(), { signal: controller.signal }),
      "cancelled",
      false,
    );
  });

  it.each([
    [429, true],
    [500, true],
    [400, false],
  ])(
    "normalizes provider status %i with retryability %s",
    async (status, retryable) => {
      const apiError = APIError.generate(
        status,
        { error: { code: "provider_code", message: "Rejected" } },
        "Rejected",
        new Headers({ "x-request-id": "request-1" }),
      );
      const create = vi.fn().mockRejectedValue(apiError);
      const provider = new OpenAIChatCompletionsProvider({ create });

      const error = await expectFactoryError(
        provider.generate(request(), activeContext),
        "provider_error",
        retryable,
      );
      expect(error.details).toMatchObject({ status });
    },
  );
});
