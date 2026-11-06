import { UsageLimit } from "void/limits";
import { outputsBucket, uploadsBucket } from "../buckets.ts";
import { convert } from "./convert.ts";
import { claimJob, finishJob, releaseJob } from "./jobs.ts";
import type { Preset, Quality } from "./steps.ts";

// The one place that takes a queued job to a finished one. Called by the queue
// consumer (queues/jobs.ts) and, in development, directly by the dev route.

/** Queue message body. Only IDs and options: messages are capped at 128 KB. */
export type JobMessage = { jobId: string; preset: Preset; quality: Quality };

/** 13 minutes: the consumer may run 15, and needs time to record the result (SPEC 8). */
export const JOB_BUDGET_MS = 13 * 60 * 1000;

export type RunJobResult =
  | { status: "skipped" }
  | { status: "succeeded"; outputKey: string; outputBytes: number; totalMs: number }
  | { status: "failed"; error: string; totalMs: number };

export async function runJob(
  message: JobMessage,
  inputKey: string,
  bindings: { UPLOADS: unknown; OUTPUTS: unknown },
): Promise<RunJobResult> {
  // A duplicate delivery finds the job already claimed and stops here.
  if (!(await claimJob(message.jobId))) {
    return { status: "skipped" };
  }

  const started = Date.now();
  let result;
  try {
    result = await convert({
      jobId: message.jobId,
      preset: message.preset,
      quality: message.quality,
      inputKey,
      uploads: uploadsBucket(bindings.UPLOADS),
      outputs: outputsBucket(bindings.OUTPUTS),
      signal: AbortSignal.timeout(JOB_BUDGET_MS),
    });
  } catch (error) {
    if (error instanceof UsageLimit) {
      // No sandbox capacity. Hand the job back so the queue's retry can claim it again.
      await releaseJob(message.jobId);
    }
    throw error;
  }
  const totalMs = Date.now() - started;

  if (result.ok) {
    await finishJob(message.jobId, { ok: true, outputKey: result.outputKey, steps: result.steps });
    return {
      status: "succeeded",
      outputKey: result.outputKey,
      outputBytes: result.outputBytes,
      totalMs,
    };
  }
  await finishJob(message.jobId, { ok: false, error: result.error, steps: result.steps });
  return { status: "failed", error: result.error, totalMs };
}
