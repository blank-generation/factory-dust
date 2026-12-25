import { z } from "zod";

import {
  ApiErrorResponseSchema,
  CreateTaskRequestSchema,
  EventPageResponseSchema,
  EventQuerySchema,
  TaskParamsSchema,
  TaskResponseSchema,
  type CreateTaskRequest,
  type EventPageResponse,
  type TaskResponse,
} from "../contracts/http.js";
import { FactoryError } from "../domain/errors.js";

export const ApiOriginSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === ""
  );
}, "Expected an HTTP origin on 127.0.0.1");

export class TaskApiClient {
  readonly #origin: string;

  constructor(
    origin = "http://127.0.0.1:4040",
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.#origin = new URL(ApiOriginSchema.parse(origin)).origin;
  }

  submit(value: CreateTaskRequest): Promise<TaskResponse> {
    return this.#request(
      "/tasks",
      "POST",
      201,
      TaskResponseSchema,
      CreateTaskRequestSchema.parse(value),
    );
  }

  status(idValue: string): Promise<TaskResponse> {
    const { id } = TaskParamsSchema.parse({ id: idValue });
    return this.#request(`/tasks/${id}`, "GET", 200, TaskResponseSchema);
  }

  events(
    idValue: string,
    queryValue: unknown = {},
  ): Promise<EventPageResponse> {
    const { id } = TaskParamsSchema.parse({ id: idValue });
    const query = EventQuerySchema.parse(queryValue);
    const search = new URLSearchParams({ limit: String(query.limit) });
    if (query.afterSequence !== null)
      search.set("afterSequence", String(query.afterSequence));
    return this.#request(
      `/tasks/${id}/events?${search.toString()}`,
      "GET",
      200,
      EventPageResponseSchema,
    );
  }

  cancel(idValue: string): Promise<TaskResponse> {
    const { id } = TaskParamsSchema.parse({ id: idValue });
    return this.#request(
      `/tasks/${id}/cancel`,
      "POST",
      202,
      TaskResponseSchema,
    );
  }

  async #request<T>(
    path: string,
    method: string,
    expectedStatus: number,
    schema: z.ZodType<T>,
    body?: CreateTaskRequest,
  ): Promise<T> {
    let response: Response;
    let value: unknown;
    try {
      response = await this.fetcher(`${this.#origin}${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      value = await response.json();
    } catch (cause) {
      throw new FactoryError(
        {
          code: "internal_error",
          message: "API request failed or returned invalid JSON",
          retryable: false,
          details: null,
        },
        { cause },
      );
    }
    if (!response.ok) {
      const error = ApiErrorResponseSchema.safeParse(value);
      if (error.success) throw new FactoryError(error.data.error);
    }
    const parsed = schema.safeParse(value);
    if (response.status !== expectedStatus || !parsed.success) {
      throw new FactoryError({
        code: "internal_error",
        message: "Invalid API response",
        retryable: false,
        details: null,
      });
    }
    return parsed.data;
  }
}
