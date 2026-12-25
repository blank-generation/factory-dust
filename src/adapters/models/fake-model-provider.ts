import {
  FactoryError,
  ModelRequestSchema,
  ModelResponseSchema,
  type ModelRequest,
  type ModelResponse,
} from "../../domain/index.js";
import type { ModelProvider } from "../../ports/models.js";
import type { OperationContext } from "../../ports/system.js";

export type FakeModelOutcome = ModelResponse | FactoryError;

export class FakeModelProvider implements ModelProvider {
  readonly requests: ModelRequest[] = [];
  private nextOutcome = 0;

  constructor(private readonly outcomes: readonly FakeModelOutcome[]) {}

  async generate(
    request: ModelRequest,
    context: OperationContext,
  ): Promise<ModelResponse> {
    await Promise.resolve();

    if (context.signal.aborted) {
      throw new FactoryError({
        code: "cancelled",
        message: "Model request was cancelled",
        retryable: false,
        details: null,
      });
    }

    const parsedRequest = ModelRequestSchema.parse(request);
    this.requests.push(parsedRequest);

    const outcome = this.outcomes[this.nextOutcome++];
    if (outcome === undefined) {
      throw new FactoryError({
        code: "provider_error",
        message: "Fake model provider has no queued outcome",
        retryable: false,
        details: { requestIndex: this.nextOutcome - 1 },
      });
    }
    if (outcome instanceof FactoryError) throw outcome;

    return ModelResponseSchema.parse(outcome);
  }
}
