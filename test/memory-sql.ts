import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type SQLInputValue, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import type { Sql } from "../server/services/data/ownership.ts";

// An in-memory SQLite loaded with the committed D1 migrations, speaking the Sql
// dialect the ownership queries use (server/services/data/ownership.ts). The tests that
// need a database run the same schema D1 gets: node:sqlite is a Node built-in, so
// nothing is added to package.json (test/ownership.test.ts, test/auth-routes.test.ts).

const MIGRATIONS = fileURLToPath(new URL("../db/migrations", import.meta.url));

/**
 * An in-memory SQLite with the committed migrations applied, speaking the Sql dialect.
 * Pass `sqlite` to reach the same database another way (drizzle, test/signed-links.test.ts).
 */
export function memorySql(sqlite: DatabaseSync = new DatabaseSync(":memory:")): Sql {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files) {
    // The drizzle-kit breakpoint markers start with `--`, so each file is plain SQL.
    sqlite.exec(readFileSync(join(MIGRATIONS, name), "utf8"));
  }
  return {
    prepare(query: string) {
      const statement = sqlite.prepare(query);
      return {
        bind: (...values: unknown[]) => {
          const args = values as SQLInputValue[];
          return {
            all: async <T>() => ({
              results: statement.all(...args) as unknown as T[],
            }),
            run: async () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
          };
        },
      };
    },
  };
}

/** One open upload row, as createUpload would store it. */
export async function seedUpload(
  db: Sql,
  id: string,
  owner: string,
  orgId: string | null = null,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO uploads (id, owner, org_id, status, file_name, size, part_size, part_count, " +
        "object_key, r2_upload_id) VALUES (?, ?, ?, 'open', 'input.png', 1, 67108864, 1, ?, 'r2-id')",
    )
    .bind(id, owner, orgId, `uploads/${id}/input`)
    .run();
}

/** The same SQLite behind drizzle, standing in for `void/db` in the route tests. */
export function memoryDrizzle(sqlite: DatabaseSync) {
  return drizzle(async (query, values, method) => {
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    const args = values as SQLInputValue[];
    if (method === "run") {
      statement.run(...args);
      return { rows: [] };
    }
    const rows = statement.all(...args) as unknown as unknown[][];
    return { rows: method === "get" ? rows[0] : rows };
  });
}
