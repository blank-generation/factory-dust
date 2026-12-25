import { describe, expect, it } from "vitest";

import {
  ModelRequestSchema,
  ModelResponseSchema,
  ModelToolCallSchema,
} from "../../src/domain/index.js";

describe("model protocol schemas", () => {
  it("accepts a bounded structured-output request", () => {
    const request = ModelRequestSchema.parse({
      role: "planner",
      model: "frontier-model",
      messages: [{ role: "user", content: "Plan this task" }],
      tools: [],
      structuredOutput: {
        name: "task_plan",
        schema: {
          type: "object",
          properties: { summary: { type: "string" } },
          required: ["summary"],
          additionalProperties: false,
        },
      },
      temperature: 0,
      maxOutputTokens: 2_000,
      reasoning: "disabled",
    });

    expect(request.reasoning).toBe("disabled");
  });

  it("keeps tool arguments encoded until the tool schema validates them", () => {
    const call = ModelToolCallSchema.parse({
      id: "provider-call-1",
      name: "read_file",
      argumentsJson: '{"path":"src/index.ts"}',
    });

    expect(call.argumentsJson).toBe('{"path":"src/index.ts"}');
  });

  it("requires calls when the provider reports a tool-call finish", () => {
    expect(
      ModelResponseSchema.safeParse({
        providerRequestId: "response-1",
        model: "qwen3.5-4b",
        content: null,
        toolCalls: [],
        finishReason: "tool_calls",
        usage: null,
        raw: null,
      }).success,
    ).toBe(false);
  });

  it("accepts the normalized LM Studio tool-call shape", () => {
    const response = ModelResponseSchema.parse({
      providerRequestId: "chatcmpl-1",
      model: "qwen3.5-4b",
      content: "",
      toolCalls: [
        {
          id: "157597903",
          name: "read_file",
          argumentsJson: '{"path":"src/index.ts"}',
        },
      ],
      finishReason: "tool_calls",
      usage: {
        inputTokens: 289,
        outputTokens: 27,
        reasoningTokens: 0,
      },
      raw: null,
    });

    expect(response.toolCalls[0]?.name).toBe("read_file");
  });
});
