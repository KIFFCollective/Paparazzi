import { env } from "cloudflare:workers";
import type { Sql } from "./ownership.ts";

// Reads that decide what happens next must see the latest data. Void's `db` reads from
// a D1 replica that may lag behind the primary between requests, so a part uploaded in
// one request might not be visible yet when the next request completes the upload.
// Void's D1 guide says to use `env.DB.withSession("first-primary")` for these reads
// (SPEC 6.1: work-deciding reads use the primary). Writes always go to the primary.
//
// Raw SQL, because Void's Drizzle helpers do not expose a primary session. The
// ownership queries (ownership.ts) run through the same session; they take it as a
// parameter so the unit tests can pass an in-memory SQLite instead.

/** The primary session, as the ownership queries use it (services/data/ownership.ts). */
export function primarySql(): Sql {
  return (
    env as unknown as { DB: { withSession(constraint: "first-primary"): Sql } }
  ).DB.withSession("first-primary");
}

/** Every recorded part of an upload, in part order, as the primary sees it now. */
export async function readPartsFromPrimary(
  uploadId: string,
): Promise<Array<{ partNumber: number; etag: string }>> {
  const { results } = await primarySql()
    .prepare(
      "SELECT part_number AS partNumber, etag FROM upload_parts WHERE upload_id = ? ORDER BY part_number",
    )
    .bind(uploadId)
    .all<{ partNumber: number; etag: string }>();
  return results;
}
