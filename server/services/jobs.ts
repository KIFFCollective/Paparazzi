import { and, db, eq, lt, sql } from "void/db";
import { env } from "void/env";
import { queues } from "void/queues";
import { type Job, jobs } from "../../db/schema.ts";
import { ApiError, fromZodError, invalidField } from "./errors.ts";
import { newId } from "./ids.ts";
import {
  type ResolvedOutput,
  type SourceInfo,
  type SubmitJobRequest,
  resolveOutput,
  submitJobSchema,
} from "./options.ts";
import { insertJobUnderCap, ownedJob, readUploadOwnedBy } from "./ownership.ts";
import { primarySql } from "./primary.ts";
import { retentionSeconds } from "./retention.ts";
import type { InputKind } from "./sniff.ts";

// Job rows and their status changes (docs/SPEC.md 8). Every change is a conditional
// UPDATE that names the status it expects, and the caller checks whether a row actually
// changed. That is the whole concurrency story (TECH_STACK principle 5): a duplicate
// queue delivery finds no `queued` row to claim and stops. Submits follow the same idea
// for the owner's cap: the count and the insert are one statement (ownership.ts).

export type StepResult = {
  tool: string;
  exitCode: number;
  ms: number;
  stderr: string;
};

/** Validates a submit request, stores the job as `queued` and sends it to the queue. */
export async function submitJob(owner: string, body: unknown): Promise<Job> {
  const job = await storeJob(owner, body);
  // If the send fails, the job stays `queued` with no message, and the sweeper fails it
  // after QUEUED_TIMEOUT_S. The caller gets the error now and can submit again.
  await queues.jobs.send({ jobId: job.id });
  return job;
}

async function storeJob(owner: string, body: unknown): Promise<Job> {
  const parsed = submitJobSchema.safeParse(body);
  if (!parsed.success) throw fromZodError(parsed.error);
  const request: SubmitJobRequest = parsed.data;

  // Read from the primary as this owner: an upload completed a moment ago must count as
  // complete, and another owner's upload must look the same as a missing one.
  const uploadId = request.inputs[0];
  const upload = await readUploadOwnedBy(primarySql(), uploadId, owner);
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
  const { output, notes } = resolveOutput(request.outputs[0], source, "outputs.0");

  // The insert itself enforces the owner's concurrency cap, so two submits that race
  // each other cannot both get under it (ownership.ts).
  const cap = env.MAX_CONCURRENT_JOBS_PER_OWNER;
  const job = await insertJobUnderCap(
    primarySql(),
    {
      id: newId(),
      owner,
      inputs: JSON.stringify(request.inputs),
      source: JSON.stringify(source),
      inputKey: upload.objectKey,
      outputs: JSON.stringify([output]),
      notes: JSON.stringify(notes),
    },
    cap,
  );
  if (!job) {
    throw new ApiError(
      "conflict",
      `You already have ${cap} jobs queued or running. Wait for one to finish before submitting another.`,
    );
  }
  return job;
}

/**
 * The job row for the queue consumer, which runs any owner's job. Routes and MCP tools
 * must not use this: they call getOwnedJob, so a foreign job looks missing (SPEC 9).
 */
export async function getJob(id: string): Promise<Job> {
  const rows = await db.select().from(jobs).where(eq(jobs.id, id)).limit(1);
  if (!rows[0]) throw new ApiError("not_found", `No job with ID ${id}.`);
  return rows[0];
}

/**
 * A job for its owner, on the primary so a job just submitted answers on the next
 * request. A missing job and another owner's job are the same 404 (ownership.ts).
 */
export async function getOwnedJob(id: string, owner: string): Promise<Job> {
  return ownedJob(primarySql(), id, owner);
}

/** Moves a job from `queued` to `running`. Returns false if someone else got it first. */
export async function claimJob(id: string): Promise<boolean> {
  return changeStatus(id, "queued", { status: "running" });
}

/** Moves a job from `running` back to `queued`, for example when no sandbox was free. */
export async function releaseJob(id: string): Promise<boolean> {
  return changeStatus(id, "running", { status: "queued" });
}

export async function finishJob(
  id: string,
  outcome:
    | {
        ok: true;
        outputKey: string;
        outputBytes: number;
        steps: StepResult[];
        /** How long the job's sandbox existed (services/convert.ts, SPEC 9). */
        sandboxSeconds: number;
      }
    | { ok: false; error: string; steps: StepResult[]; sandboxSeconds: number },
): Promise<boolean> {
  const values = outcome.ok
    ? {
        status: "succeeded" as const,
        outputKey: outcome.outputKey,
        outputBytes: outcome.outputBytes,
        steps: JSON.stringify(outcome.steps),
        sandboxSeconds: outcome.sandboxSeconds,
      }
    : {
        status: "failed" as const,
        error: outcome.error,
        steps: JSON.stringify(outcome.steps),
        sandboxSeconds: outcome.sandboxSeconds,
      };
  return changeStatus(id, "running", values);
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
    .set({ status: "failed", error: LOST_WHILE_RUNNING, updatedAt: sql`(unixepoch())` })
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
  /** Present once the job succeeded. Relative to the API host. */
  resultUrl?: string;
  outputBytes?: number;
  error?: string;
  steps?: StepResult[];
  createdAt: number;
  updatedAt: number;
};

export function toJobView(job: Job): JobView {
  const view: JobView = {
    id: job.id,
    status: job.status,
    inputs: JSON.parse(job.inputs),
    outputs: JSON.parse(job.outputs),
    notes: JSON.parse(job.notes),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
  if (job.status === "succeeded") {
    view.resultUrl = `/api/jobs/${job.id}/result`;
    if (job.outputBytes !== null) view.outputBytes = job.outputBytes;
  }
  if (job.error) view.error = job.error;
  if (job.steps) view.steps = JSON.parse(job.steps);
  return view;
}

/** The facts the consumer needs to plan and run a job. */
export function jobPlan(job: Job): { source: SourceInfo; output: ResolvedOutput } {
  const outputs: ResolvedOutput[] = JSON.parse(job.outputs);
  return { source: JSON.parse(job.source), output: outputs[0] };
}

/** The download file name: the job ID plus the container's extension. */
export function resultFileName(job: Job): string {
  const output = jobPlan(job).output;
  return `${job.id}.${output.container}`;
}
