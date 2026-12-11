import { UsageLimit } from "void/limits";
import { outputsBucket, uploadsBucket } from "../buckets.ts";
import { convert, readSandboxSeconds } from "./convert.ts";
import { claimJob, finishJob, getJobForConsumer, jobPlan, releaseJob } from "./jobs.ts";

// The one place that takes a queued job to a finished one. Called by the queue
// consumer (queues/jobs.ts).

/** Queue message body. Only the ID: the job row holds everything else (SPEC 8). */
export type JobMessage = { jobId: string };

/** 13 minutes: the consumer may run 15, and needs time to record the result (SPEC 8). */
export const JOB_BUDGET_MS = 13 * 60 * 1000;

export type RunJobResult =
  | { status: "skipped" }
  | { status: "succeeded"; outputKey: string; outputBytes: number; totalMs: number }
  | { status: "failed"; error: string; totalMs: number };

export async function runJob(
  jobId: string,
  bindings: { UPLOADS: unknown; OUTPUTS: unknown },
): Promise<RunJobResult> {
  // A duplicate delivery finds the job already claimed and stops here.
  if (!(await claimJob(jobId))) {
    return { status: "skipped" };
  }
  const job = await getJobForConsumer(jobId);

  const started = Date.now();
  let outcome;
  try {
    outcome = await convert({
      jobId,
      plan: jobPlan(job),
      inputKey: job.inputKey,
      uploads: uploadsBucket(bindings.UPLOADS),
      outputs: outputsBucket(bindings.OUTPUTS),
      signal: AbortSignal.timeout(JOB_BUDGET_MS),
    });
  } catch (error) {
    if (error instanceof UsageLimit) {
      // No sandbox capacity. Hand the job back so the queue's retry can claim it again.
      // If the sandbox was alive before the limit was hit, record the billed window so
      // it is not lost when the job is retried (PR #7 review follow-up 4).
      await releaseJob(jobId, readSandboxSeconds(error));
    }
    throw error;
  }
  const { result, sandboxSeconds } = outcome;
  const totalMs = Date.now() - started;

  if (result.ok) {
    await finishJob(jobId, {
      ok: true,
      outputKey: result.outputKey,
      outputBytes: result.outputBytes,
      steps: result.steps,
      sandboxSeconds,
      notes: [...JSON.parse(job.notes), ...result.warnings],
    });
    return {
      status: "succeeded",
      outputKey: result.outputKey,
      outputBytes: result.outputBytes,
      totalMs,
    };
  }
  await finishJob(jobId, { ok: false, error: result.error, steps: result.steps, sandboxSeconds });
  return { status: "failed", error: result.error, totalMs };
}
