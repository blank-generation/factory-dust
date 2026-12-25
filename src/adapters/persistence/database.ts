import { readFileSync } from "node:fs";

import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { z } from "zod";

import { FactoryError } from "../../domain/index.js";
import { mapPersistenceError } from "./errors.js";
import { persistenceSchema } from "./schema.js";

const DatabaseOptionsSchema = z
  .object({
    busyTimeoutMs: z.number().int().min(0).max(3_600_000).default(5_000),
    migrate: z.boolean().default(true),
  })
  .strict();

export interface PersistenceDatabase {
  readonly sqlite: Database.Database;
  readonly drizzle: BetterSQLite3Database<typeof persistenceSchema>;
  close(): void;
}

export type PersistenceDatabaseOptions = z.input<typeof DatabaseOptionsSchema>;

export function openPersistenceDatabase(
  filename: string,
  options: PersistenceDatabaseOptions = {},
): PersistenceDatabase {
  const parsedOptions = DatabaseOptionsSchema.safeParse(options);
  if (!parsedOptions.success || filename.length === 0) {
    throw new FactoryError({
      code: "invalid_input",
      message: "Invalid persistence database configuration",
      retryable: false,
      details: null,
    });
  }

  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(filename);
    sqlite.pragma("foreign_keys = ON");
    sqlite.pragma(
      `busy_timeout = ${parsedOptions.data.busyTimeoutMs.toString()}`,
    );

    if (filename !== ":memory:") {
      sqlite.pragma("journal_mode = WAL");
    }

    if (parsedOptions.data.migrate) {
      const migration = readFileSync(
        new URL("../../../drizzle/0000_initial.sql", import.meta.url),
        "utf8",
      );
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS factory_migrations (
          version TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        )
      `);
      const applied = sqlite
        .prepare("SELECT 1 FROM factory_migrations WHERE version = ?")
        .get("0000_initial");
      if (applied === undefined) {
        sqlite.transaction(() => {
          sqlite?.exec(migration);
          sqlite
            ?.prepare(
              "INSERT INTO factory_migrations (version, applied_at) VALUES (?, ?)",
            )
            .run("0000_initial", new Date().toISOString());
        })();
      }
    }

    const connection = sqlite;
    return {
      sqlite: connection,
      drizzle: drizzle(connection, { schema: persistenceSchema }),
      close: () => connection.close(),
    };
  } catch (error) {
    sqlite?.close();
    throw mapPersistenceError(error, "initialize database");
  }
}
