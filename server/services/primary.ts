import { env } from "cloudflare:workers";
import type { Upload } from "../../db/schema.ts";

// Reads that decide what happens next must see the latest data. Void's `db` reads from
// a D1 replica that may lag behind the primary between requests, so a part uploaded in
// one request might not be visible yet when the next request completes the upload.
// Void's D1 guide says to use `env.DB.withSession("first-primary")` for these reads
// (SPEC 6.1: work-deciding reads use the primary). Writes always go to the primary.
//
// Raw SQL, because Void's Drizzle helpers do not expose a primary session.

type D1 = {
  withSession(constraint: "first-primary"): {
    prepare(query: string): { bind(...values: unknown[]): { all<T>(): Promise<{ results: T[] }> } };
  };
};

function primary() {
  return (env as unknown as { DB: D1 }).DB.withSession("first-primary");
}

type UploadRow = {
  id: string;
  owner: string;
  status: Upload["status"];
  file_name: string;
  size: number;
  part_size: number;
  part_count: number;
  object_key: string;
  r2_upload_id: string;
  kind: string | null;
  dynamic_range: Upload["dynamicRange"];
  may_be_animated: number | null;
  created_at: number;
  updated_at: number;
};

/** The upload row as the primary sees it now. */
export async function readUploadFromPrimary(id: string): Promise<Upload | undefined> {
  const { results } = await primary()
    .prepare("SELECT * FROM uploads WHERE id = ?")
    .bind(id)
    .all<UploadRow>();
  const row = results[0];
  if (!row) return undefined;
  return {
    id: row.id,
    owner: row.owner,
    status: row.status,
    fileName: row.file_name,
    size: row.size,
    partSize: row.part_size,
    partCount: row.part_count,
    objectKey: row.object_key,
    r2UploadId: row.r2_upload_id,
    kind: row.kind,
    dynamicRange: row.dynamic_range,
    mayBeAnimated: row.may_be_animated === null ? null : row.may_be_animated === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Every recorded part of an upload, in part order, as the primary sees it now. */
export async function readPartsFromPrimary(
  uploadId: string,
): Promise<Array<{ partNumber: number; etag: string }>> {
  const { results } = await primary()
    .prepare(
      "SELECT part_number AS partNumber, etag FROM upload_parts WHERE upload_id = ? ORDER BY part_number",
    )
    .bind(uploadId)
    .all<{ partNumber: number; etag: string }>();
  return results;
}
