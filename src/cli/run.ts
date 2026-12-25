import { parseArgs } from "node:util";

import { z } from "zod";

import {
  CreateTaskRequestSchema,
  EventQuerySchema,
  TaskParamsSchema,
} from "../contracts/http.js";
import { FactoryError } from "../domain/errors.js";
import { ApiOriginSchema, TaskApiClient } from "./client.js";

export const CLI_HELP = `Factory Dust CLI

submit --repository <absolute-path> --objective <text> [--base-ref <ref>]
status <task-id>
events <task-id> [--after-sequence <integer>] [--limit <1-1000>]
cancel <task-id>

All commands accept --url <http://127.0.0.1:port> (default :4040).
Responses are JSON. Cancellation acknowledges intent; events returns one page.
`;

export interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
}

const CommandSchema = z.enum(["submit", "status", "events", "cancel"]);

export async function runCli(
  argv: string[],
  io: CliIO,
  fetcher: typeof fetch = fetch,
): Promise<number> {
  if (
    argv.length === 0 ||
    (argv.length === 1 && ["--help", "help"].includes(argv[0] ?? ""))
  ) {
    io.stdout(CLI_HELP);
    return 0;
  }
  let operation: () => Promise<unknown>;
  try {
    const command = CommandSchema.parse(argv[0]);
    const options: Record<string, { type: "string" }> = {
      url: { type: "string" },
    };
    if (command === "submit") {
      options.repository = { type: "string" };
      options.objective = { type: "string" };
      options["base-ref"] = { type: "string" };
    } else if (command === "events") {
      options["after-sequence"] = { type: "string" };
      options.limit = { type: "string" };
    }
    const parsed = parseArgs({
      args: argv.slice(1),
      options,
      strict: true,
      allowPositionals: true,
      tokens: true,
    });
    const seen = new Set<string>();
    for (const token of parsed.tokens) {
      if (token.kind !== "option") continue;
      if (seen.has(token.name)) throw new Error("Duplicate option");
      seen.add(token.name);
    }
    const client = new TaskApiClient(
      ApiOriginSchema.parse(parsed.values.url ?? "http://127.0.0.1:4040"),
      fetcher,
    );
    if (command === "submit") {
      z.array(z.string()).length(0).parse(parsed.positionals);
      const body = CreateTaskRequestSchema.parse({
        repositoryRoot: parsed.values.repository,
        objective: parsed.values.objective,
        ...(parsed.values["base-ref"] === undefined
          ? {}
          : { baseRef: parsed.values["base-ref"] }),
      });
      operation = () => client.submit(body);
    } else {
      const [idValue] = z.array(z.string()).length(1).parse(parsed.positionals);
      const { id } = TaskParamsSchema.parse({ id: idValue });
      if (command === "events") {
        const query = {
          ...(parsed.values["after-sequence"] === undefined
            ? {}
            : { afterSequence: parsed.values["after-sequence"] }),
          ...(parsed.values.limit === undefined
            ? {}
            : { limit: parsed.values.limit }),
        };
        EventQuerySchema.parse(query);
        operation = () => client.events(id, query);
      } else {
        operation =
          command === "status"
            ? () => client.status(id)
            : () => client.cancel(id);
      }
    }
  } catch {
    io.stderr(
      `${JSON.stringify({ error: { code: "invalid_input", message: "Invalid arguments; use --help for usage", retryable: false, details: null } })}\n`,
    );
    return 2;
  }
  try {
    io.stdout(`${JSON.stringify(await operation())}\n`);
    return 0;
  } catch (error) {
    const data =
      error instanceof FactoryError
        ? error.toJSON()
        : {
            code: "internal_error",
            message: "API request failed",
            retryable: false,
            details: null,
          };
    io.stderr(`${JSON.stringify({ error: data })}\n`);
    return 1;
  }
}
