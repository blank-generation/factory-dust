import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";

import type { TaskService } from "../../application/tasks/task-service.js";
import {
  ApiErrorResponseSchema,
  CancelTaskRequestSchema,
  CreateTaskRequestSchema,
  EmptyQuerySchema,
  EventPageResponseSchema,
  EventQuerySchema,
  ListTasksQuerySchema,
  RepositoryListResponseSchema,
  TaskListResponseSchema,
  TaskParamsSchema,
  TaskResponseSchema,
  type RepositoryOption,
} from "../../contracts/http.js";
import { FactoryError } from "../../domain/index.js";
import { UI_CSS, UI_HTML, UI_JS } from "./ui.js";

export type ApiTaskService = Pick<
  TaskService,
  "createTask" | "getTask" | "listTasks" | "listEvents" | "cancelTask"
>;

export interface ApiServerOptions {
  repositories?: () => RepositoryOption[] | Promise<RepositoryOption[]>;
}

export const API_BODY_LIMIT = 64 * 1_024;
const UI_CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'";

function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new FactoryError({
      code: "invalid_input",
      message: "Invalid request",
      retryable: false,
      details: null,
    });
  }
  return result.data;
}

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?$/;

/**
 * Binding to loopback does not stop a web page from reaching this server
 * through DNS rebinding, so the browser-supplied Host and Origin are checked.
 */
function isLocalRequest(
  host: string | undefined,
  origin: string | undefined,
): boolean {
  const normalizedHost = host?.toLowerCase();
  if (normalizedHost === undefined || !LOOPBACK_HOST.test(normalizedHost)) {
    return false;
  }
  return (
    origin === undefined || origin.toLowerCase() === `http://${normalizedHost}`
  );
}

export function createApiServer(
  service: ApiTaskService,
  options: ApiServerOptions = {},
): FastifyInstance {
  const app = Fastify({ bodyLimit: API_BODY_LIMIT, logger: false });
  const repositories = options.repositories ?? (() => []);

  app.addHook("onRequest", (request, _reply, done) => {
    if (isLocalRequest(request.headers.host, request.headers.origin)) {
      done();
      return;
    }
    done(
      new FactoryError({
        code: "policy_denied",
        message: "Request host or origin is not allowed",
        retryable: false,
        details: null,
      }),
    );
  });

  app.setErrorHandler((error, _request, reply) => {
    let status = 500;
    let data = new FactoryError({
      code: "internal_error",
      message: "Internal server error",
      retryable: false,
      details: null,
    }).toJSON();
    if (error instanceof FactoryError) {
      const statuses: Partial<Record<FactoryError["code"], number>> = {
        invalid_input: 400,
        policy_denied: 403,
        not_found: 404,
        conflict: 409,
        invalid_transition: 409,
      };
      const mapped = statuses[error.code];
      if (mapped !== undefined) {
        status = mapped;
        data = error.toJSON();
      }
    } else {
      const framework = z.object({ code: z.string() }).safeParse(error);
      const code = framework.success ? framework.data.code : "";
      if (code === "FST_ERR_CTP_BODY_TOO_LARGE") status = 413;
      else if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") status = 415;
      else if (
        [
          "FST_ERR_CTP_INVALID_JSON_BODY",
          "FST_ERR_CTP_EMPTY_JSON_BODY",
          "FST_ERR_BAD_URL",
          "FST_ERR_CTP_INVALID_CONTENT_LENGTH",
        ].includes(code)
      )
        status = 400;
      if (status !== 500) {
        data = {
          code: "invalid_input",
          message: "Invalid request",
          retryable: false,
          details: null,
        };
      }
    }
    return reply
      .code(status)
      .send(ApiErrorResponseSchema.parse({ error: data }));
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send(
      ApiErrorResponseSchema.parse({
        error: {
          code: "not_found",
          message: "Route not found",
          retryable: false,
          details: null,
        },
      }),
    ),
  );

  app.get("/", (_request, reply) =>
    reply
      .header("content-security-policy", UI_CONTENT_SECURITY_POLICY)
      .type("text/html; charset=utf-8")
      .send(UI_HTML),
  );

  app.get("/ui.js", (_request, reply) =>
    reply
      .header("content-security-policy", UI_CONTENT_SECURITY_POLICY)
      .type("text/javascript; charset=utf-8")
      .send(UI_JS),
  );

  app.get("/ui.css", (_request, reply) =>
    reply
      .header("content-security-policy", UI_CONTENT_SECURITY_POLICY)
      .type("text/css; charset=utf-8")
      .send(UI_CSS),
  );

  app.get("/repositories", async () =>
    RepositoryListResponseSchema.parse({
      repositories: await repositories(),
    }),
  );

  app.get("/tasks", async (request) => {
    const { limit } = input(ListTasksQuerySchema, request.query);
    return TaskListResponseSchema.parse({
      tasks: await service.listTasks(limit),
    });
  });

  app.post("/tasks", async (request, reply) => {
    input(EmptyQuerySchema, request.query);
    const body = input(CreateTaskRequestSchema, request.body);
    const task = TaskResponseSchema.parse(await service.createTask(body));
    return reply.code(201).header("location", `/tasks/${task.id}`).send(task);
  });

  app.get("/tasks/:id", async (request) => {
    input(EmptyQuerySchema, request.query);
    const { id } = input(TaskParamsSchema, request.params);
    return TaskResponseSchema.parse(await service.getTask(id));
  });

  app.get("/tasks/:id/events", async (request) => {
    const { id } = input(TaskParamsSchema, request.params);
    const query = input(EventQuerySchema, request.query);
    return EventPageResponseSchema.parse(
      await service.listEvents({ taskId: id, ...query }),
    );
  });

  app.post("/tasks/:id/cancel", async (request, reply) => {
    input(EmptyQuerySchema, request.query);
    const { id } = input(TaskParamsSchema, request.params);
    input(CancelTaskRequestSchema, request.body);
    const task = TaskResponseSchema.parse(await service.cancelTask(id));
    return reply.code(202).send(task);
  });

  return app;
}

export async function listenApiServer(
  app: FastifyInstance,
  port = 4_040,
): Promise<string> {
  const parsedPort = z.number().int().min(0).max(65_535).parse(port);
  return app.listen({ host: "127.0.0.1", port: parsedPort });
}
