import { sql } from "void/db";
import { integer, sqliteTable, text } from "void/schema-d1";

// One row per conversion job. M0 keeps the columns minimal; M1 adds owner, upload and
// option columns. Status changes always go through a conditional UPDATE
// (see server/services/jobs.ts), never a plain overwrite.
export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  status: text("status", { enum: ["queued", "running", "succeeded", "failed"] }).notNull(),
  preset: text("preset").notNull(),
  inputKey: text("input_key").notNull(),
  outputKey: text("output_key"),
  // JSON array of step results: tool, exit code, milliseconds, trimmed stderr.
  steps: text("steps"),
  error: text("error"),
  // Timestamps come from SQLite, not from JS, because Temporal is not available in
  // every runtime we test in yet (docs/DECISIONS.md).
  createdAt: integer("created_at")
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at")
    .notNull()
    .default(sql`(unixepoch())`),
});

export type Job = typeof jobs.$inferSelect;
