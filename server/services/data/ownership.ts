import type { Job, Upload } from "../../../db/schema.ts";
import { ApiError } from "./errors.ts";

// Who may see and create rows (docs/SPEC.md 9). A row made with an organization's
// credential belongs to that organization: any caller in it, whatever the key or user, and
// nobody else. A row without an organization belongs to the one caller that made it.
//
// Every read an HTTP route or MCP tool reaches goes through this module and names its
// caller, so a row that belongs to someone else answers exactly like a row that does not exist: one code path builds
// the 404 for both, and callers cannot tell the difference.
//
// The submit cap lives here too: the check and the insert are one SQL statement, so
// two submits racing cannot both win (the same conditional-write idea the state
// machine uses, docs/DECISIONS.md 2026-11-06).
//
// Queries take the database as a parameter and run on the primary session in
// production (primary.ts). The unit tests pass an in-memory SQLite loaded with the
// committed migrations instead, so the SQL itself is what gets tested.

/**
 * The part of D1's API these queries use. `prepare(...).bind(...)` returns a statement
 * with `all()` for reads and `run()` for writes; `run()` reports how many rows changed.
 * The type matches a `withSession("first-primary")` session (primary.ts) and is small
 * enough for the tests to fake (test/ownership.test.ts).
 */
export type Sql = {
  prepare(query: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<{ meta: { changes?: number } }>;
    };
  };
};

/**
 * Who is asking: the caller's id and the organization its credential names right now
 * (null for none, and always in token mode). Permissions are checked before this
 * (server/edge/auth.ts); this only decides which rows are theirs.
 */
export type Caller = { id: string; orgId: string | null };

/**
 * The one access rule, for `uploads` and `jobs` alike. Bind `caller.id`, then
 * `caller.orgId`. A null orgId matches no organization row: `org_id = NULL` is never true.
 */
const VISIBLE_TO_CALLER = "((org_id IS NULL AND owner = ?) OR org_id = ?)";

/** One stored output file of a succeeded job. */
export type StoredResult = { key: string; bytes: number };

/** The result of one conversion step, mirrored here so finishJobOn stays self-contained. */
export type StepResult = {
  tool: string;
  exitCode: number;
  ms: number;
  stderr: string;
};

// --- Reading one row for a caller ------------------------------------------------

type UploadRow = {
  id: string;
  owner: string;
  org_id: string | null;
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

type JobRow = {
  id: string;
  owner: string;
  org_id: string | null;
  status: Job["status"];
  inputs: string;
  source: string;
  input_key: string;
  outputs: string;
  notes: string;
  output_key: string | null;
  output_bytes: number | null;
  results: string | null;
  steps: string | null;
  error: string | null;
  sandbox_seconds: number | null;
  created_at: number;
  updated_at: number;
};

/**
 * The upload row as the caller sees it, or undefined when the upload is missing or
 * belongs to someone else. The caller decides which of those to pretend it was.
 */
export async function readUploadOwnedBy(
  db: Sql,
  id: string,
  caller: Caller,
): Promise<Upload | undefined> {
  const { results } = await db
    .prepare(`SELECT * FROM uploads WHERE id = ? AND ${VISIBLE_TO_CALLER}`)
    .bind(id, caller.id, caller.orgId)
    .all<UploadRow>();
  return results[0] ? toUpload(results[0]) : undefined;
}

/** The upload row for a caller who may reach it. A missing upload and a foreign one answer the same 404. */
export async function ownedUpload(db: Sql, id: string, caller: Caller): Promise<Upload> {
  const upload = await readUploadOwnedBy(db, id, caller);
  if (!upload) throw new ApiError("not_found", `No upload with ID ${id}.`);
  return upload;
}

/** The job row for a caller who may reach it. A missing job and a foreign one answer the same 404. */
export async function ownedJob(db: Sql, id: string, caller: Caller): Promise<Job> {
  const { results } = await db
    .prepare(`SELECT * FROM jobs WHERE id = ? AND ${VISIBLE_TO_CALLER}`)
    .bind(id, caller.id, caller.orgId)
    .all<JobRow>();
  const row = results[0];
  if (!row) throw new ApiError("not_found", `No job with ID ${id}.`);
  return toJob(row);
}

/**
 * Who a signed link acts as (services/results/links.ts): such a request names no caller, so it
 * gets the row's own owner and organization. The signature covers the owner. Never answer
 * a request with this value.
 */
export async function ownerOfRow(
  db: Sql,
  table: "uploads" | "jobs",
  id: string,
): Promise<Caller | undefined> {
  const { results } = await db
    .prepare(`SELECT owner, org_id FROM ${table} WHERE id = ?`)
    .bind(id)
    .all<{ owner: string; org_id: string | null }>();
  return results[0] ? { id: results[0].owner, orgId: results[0].org_id } : undefined;
}

// --- Creating a job under the concurrency cap ------------------------------

/** The columns a submit fills in; the rest get their defaults in SQL. */
export type NewJob = {
  id: string;
  owner: string;
  /** The caller's organization, when the credential names one. Nullable. */
  orgId: string | null;
  /** JSON array of upload IDs. */
  inputs: string;
  /** JSON source facts for routing. */
  source: string;
  inputKey: string;
  /** JSON array of resolved outputs. */
  outputs: string;
  /** JSON array of notes for the caller. */
  notes: string;
};

/**
 * Stores a `queued` job unless `cap` jobs are already queued or running for its
 * organization, or, without one, for its owner's personal jobs. Then nothing is written
 * and undefined comes back. The count and the insert are one statement, so two submits
 * that race each other cannot both get under the cap: D1 serializes writes, and the
 * second statement sees the first one's row.
 */
export async function insertJobUnderCap(
  db: Sql,
  job: NewJob,
  cap: number,
): Promise<Job | undefined> {
  const sameLimit = job.orgId === null ? "org_id IS NULL AND owner = ?" : "org_id = ?";
  const insert = await db
    .prepare(
      "INSERT INTO jobs (id, owner, org_id, status, inputs, source, input_key, outputs, notes) " +
        "SELECT ?, ?, ?, 'queued', ?, ?, ?, ?, ? " +
        `WHERE (SELECT COUNT(*) FROM jobs WHERE ${sameLimit} AND status IN ('queued', 'running')) < ?`,
    )
    .bind(
      job.id,
      job.owner,
      job.orgId,
      job.inputs,
      job.source,
      job.inputKey,
      job.outputs,
      job.notes,
      job.orgId ?? job.owner,
      cap,
    )
    .run();
  if (insert.meta.changes !== 1) return undefined;

  // Read the stored row back for its defaults (timestamps, status). The same primary
  // session sees its own write, so the row is there.
  const { results } = await db
    .prepare("SELECT * FROM jobs WHERE id = ?")
    .bind(job.id)
    .all<JobRow>();
  const row = results[0];
  if (!row) throw new ApiError("conflict", `Job ${job.id} was stored but cannot be read back.`);
  return toJob(row);
}

// --- Row mapping -------------------------------------------------------------------

// Raw rows come back with SQLite's column names; the services use the drizzle schema's
// names, so each row is mapped the way primary.ts used to map uploads.

function toUpload(row: UploadRow): Upload {
  return {
    id: row.id,
    owner: row.owner,
    orgId: row.org_id,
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

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    owner: row.owner,
    orgId: row.org_id,
    status: row.status,
    inputs: row.inputs,
    source: row.source,
    inputKey: row.input_key,
    outputs: row.outputs,
    notes: row.notes,
    outputKey: row.output_key,
    outputBytes: row.output_bytes,
    results: row.results,
    steps: row.steps,
    error: row.error,
    sandboxSeconds: row.sandbox_seconds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// --- Finishing a job (testable) --------------------------------------------------

/**
 * The implementation behind `finishJob` in jobs/lifecycle.ts, taking its database as a parameter
 * so unit tests can run it against an in-memory SQLite (test/ownership.test.ts). The
 * conditional UPDATE is the same one the queue consumer relies on: a duplicate finish
 * finds the row already past `running` and changes nothing.
 */
export async function finishJobOn(
  db: Sql,
  id: string,
  outcome:
    | {
        ok: true;
        /** One per output, in the job's order. */
        results: StoredResult[];
        steps: StepResult[];
        sandboxSeconds: number;
        /** Replaces the job's notes; left as they are when absent. */
        notes?: string[];
      }
    | { ok: false; error: string; steps: StepResult[]; sandboxSeconds: number },
): Promise<boolean> {
  if (outcome.ok) {
    const { meta } = await db
      .prepare(
        "UPDATE jobs SET status = 'succeeded', output_key = ?, output_bytes = ?, results = ?, " +
          "steps = ?, sandbox_seconds = ?, notes = coalesce(?, notes), " +
          "updated_at = unixepoch() " +
          "WHERE id = ? AND status = 'running'",
      )
      .bind(
        outcome.results[0].key,
        outcome.results[0].bytes,
        JSON.stringify(outcome.results),
        JSON.stringify(outcome.steps),
        outcome.sandboxSeconds,
        outcome.notes ? JSON.stringify(outcome.notes) : null,
        id,
      )
      .run();
    return meta.changes === 1;
  }
  const { meta } = await db
    .prepare(
      "UPDATE jobs SET status = 'failed', error = ?, steps = ?, sandbox_seconds = ?, " +
        "updated_at = unixepoch() WHERE id = ? AND status = 'running'",
    )
    .bind(outcome.error, JSON.stringify(outcome.steps), outcome.sandboxSeconds, id)
    .run();
  return meta.changes === 1;
}
