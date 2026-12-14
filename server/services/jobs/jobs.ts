import { and, db, eq, lt, sql } from "void/db";
import { env } from "void/env";
import { queues } from "void/queues";
import { type Job, jobs } from "../../../db/schema.ts";
import { ApiError, fromZodError, invalidField } from "../data/errors.ts";
import { newId } from "../data/ids.ts";
import {
  type ResolvedOutput,
  type SourceInfo,
  type SubmitJobRequest,
  resolveOutputs,
  submitJobSchema,
} from "../plan/options.ts";
import {
  type Caller,
  type StepResult,
  type StoredResult,
  finishJobOn,
  insertJobUnderCap,
  ownedJob,
  readUploadOwnedBy,
} from "../data/ownership.ts";
import { primarySql } from "../data/primary.ts";
import { retentionSeconds } from "../results/retention.ts";
import type { InputKind } from "../uploads/sniff.ts";
import { WARNING_PREFIX } from "../plan/warnings.ts";

export { type StepResult, type StoredResult } from "../data/ownership.ts";

// Job rows and their status changes (docs/SPEC.md 8). Every change is a conditional
// UPDATE that names the status it expects, and the caller checks whether a row actually
// changed. That is the whole concurrency story (TECH_STACK principle 5): a duplicate
// queue delivery finds no `queued` row to claim and stops. Submits follow the same idea
// for the concurrency cap: the count and the insert are one statement (ownership.ts).

/** Validates a submit request, stores the job as `queued` and sends it to the queue. */
export async function submitJob(caller: Caller, body: unknown): Promise<Job> {
  const job = await storeJob(caller, body);
  try {
    await queues.jobs.send({ jobId: job.id });
  } catch (error) {
    // A failed send would leave the queued row holding a cap slot for up to 65 minutes
    // (the sweeper's QUEUED_TIMEOUT_S plus the cron interval), locking the caller out
    // while their retries are refused with 409. Mark it failed now so the slot frees
    // and the caller can resubmit at once (PR #7 review follow-up 1).
    await failQueuedRow(job.id, "The job could not be queued. Please submit it again.");
    throw error;
  }
  return job;
}

async function storeJob(caller: Caller, body: unknown): Promise<Job> {
  const parsed = submitJobSchema.safeParse(body);
  if (!parsed.success) throw fromZodError(parsed.error);
  const request: SubmitJobRequest = parsed.data;

  // Read from the primary as this caller: an upload completed a moment ago must count as
  // complete, and a foreign upload must look the same as a missing one.
  const uploadId = request.inputs[0];
  const upload = await readUploadOwnedBy(primarySql(), uploadId, caller);
  if (!upload) throw invalidField("inputs.0", `No upload with ID ${uploadId}.`);
  if (upload.status !== "complete" || !upload.kind || !upload.dynamicRange) {
    throw invalidField(
      "inputs.0",
      `Upload ${uploadId} is ${upload.status}; only complete uploads can be used.`,
    );
  }

  const source: SourceInfo = {
    kind: upload.kind as InputKind,
    dynamicRange: upload.dynamicRange,
    mayBeAnimated: upload.mayBeAnimated ?? false,
  };
  const { outputs, notes } = resolveOutputs(request.outputs, source);

  // The insert itself enforces the concurrency cap (per organization, else per owner), so two submits that race
  // each other cannot both get under it (ownership.ts).
  // The validator in env.ts ensures this is a positive integer at startup.
  const cap = env.MAX_CONCURRENT_JOBS_PER_OWNER as number;
  const job = await insertJobUnderCap(
    primarySql(),
    {
      id: newId(),
      owner: caller.id,
      orgId: caller.orgId,
      inputs: JSON.stringify(request.inputs),
      source: JSON.stringify(source),
      inputKey: upload.objectKey,
      outputs: JSON.stringify(outputs),
      notes: JSON.stringify(notes),
    },
    cap,
  );
  if (!job) {
    throw new ApiError(
      "conflict",
      `${caller.orgId === null ? "You already have" : "Your organization already has"} ${cap} jobs ` +
        "queued or running. Wait for one to finish before submitting another.",
    );
  }
  return job;
}

/**
 * Marks a `queued` row `failed` when the queue send itself failed, so the cap
 * slot frees immediately instead of waiting for the sweeper's one-hour timeout.
 * The WHERE is conditional: if the job has already been claimed (running) between the
 * send failure and this cleanup, we leave it alone — the consumer will finish it.
 */
export async function failQueuedRow(id: string, error: string): Promise<void> {
  await db
    .update(jobs)
    .set({ status: "failed", error, updatedAt: sql`(unixepoch())` })
    .where(and(eq(jobs.id, id), eq(jobs.status, "queued")));
}

/**
 * The job row for the queue consumer, which runs anyone's job. Routes and MCP tools
 * must not use this: they call getOwnedJob, so a foreign job looks missing (SPEC 9).
 * The name makes that boundary obvious — a caller that reaches for it should pause.
 */
export async function getJobForConsumer(id: string): Promise<Job> {
  const rows = await db.select().from(jobs).where(eq(jobs.id, id)).limit(1);
  if (!rows[0]) throw new ApiError("not_found", `No job with ID ${id}.`);
  return rows[0];
}

/**
 * A job for a caller who may reach it, on the primary so a job just submitted answers on the next
 * request. A missing job and a foreign job are the same 404 (ownership.ts).
 */
export async function getOwnedJob(id: string, caller: Caller): Promise<Job> {
  return ownedJob(primarySql(), id, caller);
}

/** Moves a job from `queued` to `running`. Returns false if someone else got it first. */
export async function claimJob(id: string): Promise<boolean> {
  return changeStatus(id, "queued", { status: "running" });
}

/**
 * Moves a job from `running` back to `queued`, for example when no sandbox was free.
 * If the sandbox ran for a known window before being handed back, that time is added to
 * the row's running total so billing does not lose it (PR #7 review follow-up 4).
 */
export async function releaseJob(id: string, sandboxSeconds?: number): Promise<boolean> {
  if (sandboxSeconds && sandboxSeconds > 0) {
    const changed = await db
      .update(jobs)
      .set({
        status: "queued",
        sandboxSeconds: sql`coalesce(sandbox_seconds, 0) + ${sandboxSeconds}`,
        updatedAt: sql`(unixepoch())`,
      })
      .where(and(eq(jobs.id, id), eq(jobs.status, "running")))
      .returning({ id: jobs.id });
    return changed.length === 1;
  }
  return changeStatus(id, "running", { status: "queued" });
}

export async function finishJob(
  id: string,
  outcome:
    | {
        ok: true;
        results: StoredResult[];
        steps: StepResult[];
        /** How long the job's sandbox existed (services/jobs/sandbox.ts, SPEC 9). */
        sandboxSeconds: number;
        /** The job's notes, with any warnings from the conversion added. */
        notes?: string[];
      }
    | { ok: false; error: string; steps: StepResult[]; sandboxSeconds: number },
): Promise<boolean> {
  return finishJobOn(primarySql(), id, outcome);
}

// --- Stuck jobs (the sweeper, crons/sweep-stuck-jobs.ts) ---------------------------

/**
 * A job `running` for longer than this has lost its consumer: a queue consumer may run
 * for 15 minutes at most [CF], so the job will never be finished by it.
 */
export const RUNNING_TIMEOUT_S = 20 * 60;

/**
 * A job `queued` for longer than this has lost its queue message: the consumer gives up
 * retrying after about 30 minutes (queues/jobs.ts), or the send itself failed.
 */
export const QUEUED_TIMEOUT_S = 60 * 60;

const LOST_WHILE_RUNNING =
  "The job stopped without reporting a result: the converter crashed or ran past the " +
  "15-minute limit. Submit it again; if it fails again, try a lower quality or a smaller image.";
const LOST_WHILE_QUEUED =
  "No converter was free to run the job within an hour. Submit it again later.";

/** Marks stuck jobs `failed` and returns their IDs, split by the status they were in. */
export async function failStuckJobs(): Promise<{ running: string[]; queued: string[] }> {
  const running = await db
    .update(jobs)
    .set({
      status: "failed",
      error: LOST_WHILE_RUNNING,
      // The sandbox was alive from the claim (updated_at) to now — the most expensive
      // jobs, so we record the billed window rather than leave NULL (PR #7 review #4).
      // max(0, ...) guards against clock drift making updated_at slightly in the future.
      sandboxSeconds: sql`max(0, (unixepoch()) - updated_at)`,
      updatedAt: sql`(unixepoch())`,
    })
    .where(
      and(
        eq(jobs.status, "running"),
        // updated_at is set when the job is claimed, so this is the time since the claim.
        lt(jobs.updatedAt, sql`(unixepoch() - ${RUNNING_TIMEOUT_S})`),
      ),
    )
    .returning({ id: jobs.id });
  const queued = await db
    .update(jobs)
    .set({ status: "failed", error: LOST_WHILE_QUEUED, updatedAt: sql`(unixepoch())` })
    .where(
      and(
        eq(jobs.status, "queued"),
        // created_at, not updated_at: a job handed back for lack of a sandbox is
        // `queued` again with a fresh updated_at, but it has still waited since creation.
        lt(jobs.createdAt, sql`(unixepoch() - ${QUEUED_TIMEOUT_S})`),
      ),
    )
    .returning({ id: jobs.id });
  return { running: running.map((row) => row.id), queued: queued.map((row) => row.id) };
}

/**
 * Marks succeeded jobs whose result has passed its retention period `expired`, so status
 * and downloads say so instead of pointing at a file R2 has deleted (or soon will: R2
 * deletes within about a day of the rule's age). updated_at is the finish time.
 */
export async function expireOldResults(): Promise<string[]> {
  const expired = await db
    .update(jobs)
    .set({ status: "expired", updatedAt: sql`(unixepoch())` })
    .where(
      and(
        eq(jobs.status, "succeeded"),
        lt(jobs.updatedAt, sql`(unixepoch() - ${retentionSeconds("results")})`),
      ),
    )
    .returning({ id: jobs.id });
  return expired.map((row) => row.id);
}

async function changeStatus(
  id: string,
  from: Job["status"],
  values: Partial<typeof jobs.$inferInsert>,
): Promise<boolean> {
  const changed = await db
    .update(jobs)
    .set({ ...values, updatedAt: sql`(unixepoch())` })
    .where(and(eq(jobs.id, id), eq(jobs.status, from)))
    .returning({ id: jobs.id });
  return changed.length === 1;
}

// --- What callers see ------------------------------------------------------------

export type JobView = {
  id: string;
  status: Job["status"];
  inputs: string[];
  outputs: ResolvedOutput[];
  notes: string[];
  /** Problems the caller should know about before using the result. */
  warnings?: string[];
  /** Present once the job succeeded: the first output's. Relative to the API host. */
  resultUrl?: string;
  outputBytes?: number;
  /** Present once the job succeeded: every output, in the order of `outputs`. */
  results?: ResultView[];
  error?: string;
  steps?: StepResult[];
  createdAt: number;
  updatedAt: number;
};

export function toJobView(job: Job): JobView {
  const notes: string[] = JSON.parse(job.notes);
  const warnings = notes.filter((note) => note.startsWith(WARNING_PREFIX));
  const view: JobView = {
    id: job.id,
    status: job.status,
    inputs: JSON.parse(job.inputs),
    outputs: JSON.parse(job.outputs),
    notes: notes.filter((note) => !note.startsWith(WARNING_PREFIX)),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
  if (job.status === "succeeded") {
    view.resultUrl = `/api/jobs/${job.id}/result`;
    if (job.outputBytes !== null) view.outputBytes = job.outputBytes;
    view.results = resultViews(job);
  }
  if (warnings.length > 0) view.warnings = warnings;
  if (job.error) view.error = job.error;
  if (job.steps) view.steps = JSON.parse(job.steps);
  return view;
}

/** The facts the consumer needs to plan and run a job. */
export function jobPlan(job: Job): { source: SourceInfo; outputs: ResolvedOutput[] } {
  return { source: JSON.parse(job.source), outputs: JSON.parse(job.outputs) };
}

/** The stored files of a succeeded job, in the order of its outputs. */
export function storedResults(job: Job): StoredResult[] {
  if (job.results) return JSON.parse(job.results);
  // A row finished before jobs could write several outputs.
  if (!job.outputKey) return [];
  return [{ key: job.outputKey, bytes: job.outputBytes ?? 0 }];
}

/**
 * The download file name: the job ID and the container's extension, with the output's
 * number after the first so that one job's files never share a name.
 */
export function resultFileName(job: Job, index = 0): string {
  const output = jobPlan(job).outputs[index];
  if (!output) throw new ApiError("not_found", `Job ${job.id} has no result ${index}.`);
  const number = index === 0 ? "" : `-${index}`;
  const wrapper = output.compression === "lzma" ? ".lzma" : "";
  return `${job.id}${number}.${output.container}${wrapper}`;
}

export type ResultView = {
  index: number;
  format: string;
  fileName: string;
  bytes: number;
  /** Relative to the API host. */
  resultUrl: string;
};

export function resultViews(job: Job): ResultView[] {
  const { outputs } = jobPlan(job);
  // A stored file with no output to describe it is left out, not a crash.
  return storedResults(job)
    .slice(0, outputs.length)
    .map((result, index) => ({
      index,
      format: outputs[index].format,
      fileName: resultFileName(job, index),
      bytes: result.bytes,
      resultUrl: `/api/jobs/${job.id}/results/${index}`,
    }));
}
