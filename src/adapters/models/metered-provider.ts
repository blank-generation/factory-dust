import {
  ModelResponseSchema,
  type AgentRole,
  type ModelRequest,
  type ModelResponse,
  type ModelUsage,
} from "../../domain/index.js";
import type { ModelProvider, OperationContext } from "../../ports/index.js";

export class MeteredProvider implements ModelProvider {
  readonly #usage = new Map<AgentRole, ModelUsage>();
  constructor(private readonly inner: ModelProvider) {}

  async generate(
    request: ModelRequest,
    context: OperationContext,
  ): Promise<ModelResponse> {
    const result = ModelResponseSchema.parse(
      await this.inner.generate(request, context),
    );
    if (result.usage !== null) {
      const prior = this.#usage.get(request.role) ?? {
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      };
      this.#usage.set(request.role, {
        inputTokens: prior.inputTokens + result.usage.inputTokens,
        outputTokens: prior.outputTokens + result.usage.outputTokens,
        reasoningTokens: prior.reasoningTokens + result.usage.reasoningTokens,
      });
    }
    return result;
  }

  take(role: AgentRole): ModelUsage | null {
    const value = this.#usage.get(role) ?? null;
    this.#usage.delete(role);
    return value;
  }
}
