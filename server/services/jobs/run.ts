import { JOB_BUDGET_MS } from "../plan/limits.ts";
import { UsageLimit } from "void/limits";
import { outputsBucket, uploadsBucket } from "../../edge/buckets.ts";
import {
  recordCostRejection,
  recordJobFinished,
  recordQueueWait,
  type Via,
} from "../metrics/events.ts";
import { convert, readSandboxSeconds } from "./sandbox.ts";
import { type StoredResult } from "../data/ownership.ts";
import { claimJob, finishJob, getJobForConsumer, releaseJob } from "./lifecycle.ts";
import { jobPlan } from "./views.ts";

// The one place that takes a queued job to a finished one. Called by the queue
// consumer (queues/jobs.ts).

/** Queue message body. The job row holds everything the job needs (SPEC 8). */
export type JobMessage = {
  jobId: string;
  /** For metrics only. Missing on messages sent before it was added. */
  via?: Via;
};

export type RunJobResult =
  | { status: "skipped" }
  | { status: "succeeded"; results: StoredResult[]; totalMs: number }
  | { status: "failed"; error: string; totalMs: number };

export async function runJob(
  { jobId, via }: JobMessage,
  env: { UPLOADS: unknown; OUTPUTS: unknown },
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
      uploads: uploadsBucket(env.UPLOADS),
      outputs: outputsBucket(env.OUTPUTS),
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
  // Recorded only now: a job handed back for lack of a sandbox is still waiting.
  await recordQueueWait(env, "started", Math.round(started / 1000) - job.createdAt);
  const finished = { source: job.source, outputs: job.outputs, via, durationMs: totalMs };

  if (result.ok) {
    const recorded = await finishJob(jobId, {
      ok: true,
      results: result.results,
      steps: result.steps,
      sandboxSeconds,
      notes: [...JSON.parse(job.notes), ...result.warnings],
    });
    // False when the sweeper failed the job first, and recorded it.
    if (recorded) await recordJobFinished(env, { ...finished, status: "succeeded" });
    return { status: "succeeded", results: result.results, totalMs };
  }
  const recorded = await finishJob(jobId, {
    ok: false,
    error: result.error,
    steps: result.steps,
    sandboxSeconds,
  });
  if (recorded) {
    await recordJobFinished(env, { ...finished, status: "failed" });
    if (result.slowAt) await recordCostRejection(env, result.slowAt);
  }
  return { status: "failed", error: result.error, totalMs };
}
