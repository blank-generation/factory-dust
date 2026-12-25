import { describe, expect, it } from "vitest";

import { FakeModelProvider } from "../../src/adapters/models/fake-model-provider.js";
import { FactoryError, type ModelRequest } from "../../src/domain/index.js";

const request: ModelRequest = {
  role: "planner",
  model: "fake-model",
  messages: [{ role: "user", content: "Plan" }],
  tools: [],
  structuredOutput: null,
  temperature: 0,
  maxOutputTokens: 100,
  reasoning: "disabled",
};

const response = {
  providerRequestId: "fake-1",
  model: "fake-model",
  content: "Planned",
  toolCalls: [],
  finishReason: "stop" as const,
  usage: { inputTokens: 1, outputTokens: 2, reasoningTokens: 0 },
  raw: null,
};

describe("FakeModelProvider", () => {
  it("returns queued outcomes in order and records validated requests", async () => {
    const provider = new FakeModelProvider([response, response]);
    const context = { signal: new AbortController().signal };

    await expect(provider.generate(request, context)).resolves.toEqual(
      response,
    );
    await expect(provider.generate(request, context)).resolves.toEqual(
      response,
    );
    expect(provider.requests).toEqual([request, request]);
  });

  it("supports deterministic failures and queue exhaustion", async () => {
    const failure = new FactoryError({
      code: "provider_error",
      message: "Seeded failure",
      retryable: true,
      details: null,
    });
    const provider = new FakeModelProvider([failure]);
    const context = { signal: new AbortController().signal };

    await expect(provider.generate(request, context)).rejects.toBe(failure);
    await expect(provider.generate(request, context)).rejects.toMatchObject({
      code: "provider_error",
      retryable: false,
    });
  });

  it("does not consume an outcome when already cancelled", async () => {
    const provider = new FakeModelProvider([response]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      provider.generate(request, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "cancelled" });
    await expect(
      provider.generate(request, { signal: new AbortController().signal }),
    ).resolves.toEqual(response);
  });
});
