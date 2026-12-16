import { and, db, eq, sql } from "void/db";
import { env } from "void/env";
import { queues } from "void/queues";
import { type Job, jobs } from "../../../db/schema.ts";
import { ApiError, fromZodError, invalidField } from "../data/errors.ts";
import { newId } from "../data/ids.ts";
import type { Via } from "../metrics/events.ts";
import { insertJobUnderCap, readUploadOwnedBy, type Caller } from "../data/ownership.ts";
import { primarySql } from "../data/primary.ts";
import { type SourceInfo, resolveOutputs } from "../plan/resolve.ts";
import { type SubmitJobRequest, submitJobSchema } from "../plan/schema.ts";
import type { InputKind } from "../uploads/sniff.ts";

// Submitting a job (docs/SPEC.md 8). The concurrency cap is enforced by the insert itself:
// the count and the insert are one statement (data/ownership.ts).

/** Validates a submit request, stores the job as `queued` and sends it to the queue. */
export async function submitJob(caller: Caller, body: unknown, via: Via): Promise<Job> {
  const job = await storeJob(caller, body);
  try {
    // `via` rides on the message, for metrics: the job row has no use for it.
    await queues.jobs.send({ jobId: job.id, via });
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
