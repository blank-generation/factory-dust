import {
  FactoryError,
  JsonValueSchema,
  ModelToolCallSchema,
  ToolCallRecordSchema,
  ToolExecutionResultSchema,
  type JsonValue,
  type ModelToolCall,
  type ToolDefinition,
  type ToolExecutionResult,
  type ToolName,
} from "../../domain/index.js";
import type {
  Clock,
  EventRepository,
  IdGenerator,
  RunRepository,
  TaskRepository,
  ToolExecutionContext,
  ToolRegistry,
} from "../../ports/index.js";

export class AuditedTools implements ToolRegistry {
  constructor(
    private readonly inner: ToolRegistry,
    private readonly tasks: TaskRepository,
    private readonly runs: RunRepository,
    private readonly events: EventRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly pending: Set<Promise<unknown>>,
  ) {}

  definitions(names: ReadonlySet<ToolName>): ToolDefinition[] {
    return this.inner.definitions(names);
  }
  validateInput(name: ToolName, input: JsonValue): JsonValue {
    return this.inner.validateInput(name, input);
  }

  async execute(
    value: ModelToolCall,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const operation = this.#execute(value, context);
    this.pending.add(operation);
    try {
      return await operation;
    } finally {
      this.pending.delete(operation);
    }
  }

  async #execute(
    value: ModelToolCall,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const call = ModelToolCallSchema.parse(value);
    const id = this.ids.toolCallId();
    const input = this.inner.validateInput(
      call.name,
      JsonValueSchema.parse(JSON.parse(call.argumentsJson)),
    );
    await this.runs.createToolCall(
      ToolCallRecordSchema.parse({
        id,
        taskId: context.taskId,
        agentRunId: context.agentRunId,
        tool: call.name,
        status: "running",
        input,
        output: null,
        error: null,
        startedAt: this.clock.now(),
        completedAt: null,
      }),
    );
    const task = await this.tasks.findById(context.taskId);
    if (task === null)
      throw new FactoryError({
        code: "not_found",
        message: "Tool task missing",
        retryable: false,
        details: null,
      });
    const event = {
      taskId: context.taskId,
      actor: "worker" as const,
      agentRunId: context.agentRunId,
      revision: task.revisionCount,
      payload: { toolCallId: id, tool: call.name },
    };
    await this.events.append({
      ...event,
      id: this.ids.eventId(),
      type: "tool.requested",
      occurredAt: this.clock.now(),
    });
    try {
      const result = ToolExecutionResultSchema.parse(
        await this.inner.execute(call, context),
      );
      await this.runs.updateToolCall(id, {
        status: "completed",
        output: result.output,
        error: null,
        completedAt: this.clock.now(),
      });
      await this.events.append({
        ...event,
        id: this.ids.eventId(),
        type: "tool.completed",
        occurredAt: this.clock.now(),
      });
      return result;
    } catch (cause) {
      const error =
        cause instanceof FactoryError
          ? cause
          : new FactoryError({
              code: "tool_error",
              message: "Tool execution failed",
              retryable: false,
              details: null,
            });
      await this.runs.updateToolCall(id, {
        status: error.code === "cancelled" ? "cancelled" : "failed",
        output: null,
        error: error.toJSON(),
        completedAt: this.clock.now(),
      });
      await this.events.append({
        ...event,
        id: this.ids.eventId(),
        type: "tool.failed",
        occurredAt: this.clock.now(),
      });
      throw error;
    }
  }
}
