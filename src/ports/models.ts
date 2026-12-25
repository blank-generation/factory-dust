import type { ModelRequest, ModelResponse } from "../domain/index.js";

import type { OperationContext } from "./system.js";

export interface ModelProvider {
  generate(
    request: ModelRequest,
    context: OperationContext,
  ): Promise<ModelResponse>;
}
