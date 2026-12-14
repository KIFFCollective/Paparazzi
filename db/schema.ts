import { sql } from "void/db";
import { index, integer, primaryKey, real, sqliteTable, text } from "void/schema-d1";

// Status changes always go through a conditional UPDATE that names the status it
// expects (see server/services/uploads/uploads.ts and services/jobs/), never a plain overwrite.
//
// Timestamps come from SQLite, not from JS (docs/DECISIONS.md).

const createdAt = () =>
  integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`);
const updatedAt = () =>
  integer("updated_at")
    .notNull()
    .default(sql`(unixepoch())`);

/** One row per upload: an R2 multipart upload while open, a source file once complete. */
export const uploads = sqliteTable("uploads", {
  id: text("id").primaryKey(),
  /**
   * Who made the row: the `sub` of the caller's token in token mode, `principal.id` in
   * Bouncer mode (docs/research/auth-with-bouncer.md section 5). Decides access only
   * when `org_id` is null.
   */
  owner: text("owner").notNull(),
  /**
   * The organization behind the caller's credential, when Bouncer names one; null in
   * token mode and for credentials without one. When set, the row belongs to that
   * organization (services/data/ownership.ts), which is also who M3 bills.
   */
  orgId: text("org_id"),
  status: text("status", { enum: ["open", "complete", "aborted", "expired"] }).notNull(),
  /** Name the client gave. Used only for the TGA check and download names. */
  fileName: text("file_name").notNull(),
  size: integer("size").notNull(),
  partSize: integer("part_size").notNull(),
  partCount: integer("part_count").notNull(),
  /** Key in the uploads bucket. Picked by the server, never by the client. */
  objectKey: text("object_key").notNull(),
  /** R2's multipart upload ID. */
  r2UploadId: text("r2_upload_id").notNull(),
  // Filled in when the upload completes and its bytes have been sniffed.
  kind: text("kind"),
  dynamicRange: text("dynamic_range", { enum: ["sdr", "hdr"] }),
  mayBeAnimated: integer("may_be_animated", { mode: "boolean" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Etags of uploaded parts. A retried part overwrites its row. */
export const uploadParts = sqliteTable(
  "upload_parts",
  {
    uploadId: text("upload_id").notNull(),
    partNumber: integer("part_number").notNull(),
    etag: text("etag").notNull(),
  },
  (table) => [primaryKey({ columns: [table.uploadId, table.partNumber] })],
);

/** One row per conversion job. */
export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    /** The organization the job belongs to, as on uploads. */
    orgId: text("org_id"),
    status: text("status", {
      enum: ["queued", "running", "succeeded", "failed", "expired"],
    }).notNull(),
    /** JSON array of upload IDs. Exactly one in v1. */
    inputs: text("inputs").notNull(),
    /** JSON: the source facts routing needs (kind, dynamic range, animation). */
    source: text("source").notNull(),
    inputKey: text("input_key").notNull(),
    /** JSON array of resolved outputs, every default filled in, one per file written. */
    outputs: text("outputs").notNull(),
    /** JSON array of notes for the caller, for example "the output is KTX2". */
    notes: text("notes").notNull(),
    outputKey: text("output_key"),
    outputBytes: integer("output_bytes"),
    /**
     * JSON array of `{ key, bytes }`, one per output. `output_key` and `output_bytes`
     * repeat the first. Null on rows finished before jobs could write several.
     */
    results: text("results"),
    // JSON array of step results: tool, exit code, milliseconds, trimmed stderr.
    steps: text("steps"),
    error: text("error"),
    /**
     * Seconds the job's sandbox existed, from the first file operation to its destroy
     * (services/jobs/sandbox.ts). Memory and disk are billed for exactly that window
     * (SPEC 5.3, 12), so it is recorded from day one (SPEC 9) and pricing reads it in
     * M3. Null while the job is queued or running.
     */
    sandboxSeconds: real("sandbox_seconds"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    /** Index for org-scoped running-job count. */
    index("idx_jobs_org_status").on(table.orgId, table.status),
    /** Index for personal running-job count (org_id IS NULL AND owner = ?). */
    index("idx_jobs_owner_status").on(table.owner, table.status),
  ],
);

export type Upload = typeof uploads.$inferSelect;
export type Job = typeof jobs.$inferSelect;
