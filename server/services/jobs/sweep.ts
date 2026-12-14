import { getSandbox } from "void/sandbox";
import { sandboxIdFor } from "../data/ids.ts";
import { expireOldResults, failStuckJobs } from "./lifecycle.ts";
import { expireOldUploads } from "../uploads/uploads.ts";

// The sweeper (docs/SPEC.md 8). Two jobs:
//
// 1. Fail stuck jobs. Void sets no dead-letter queue, so D1 is the source of truth and
//    this is the safety net for jobs the queue lost: a consumer that crashed or ran out
//    of time, a message whose retries ran out, a send that failed.
// 2. Mark uploads and results `expired` once their retention period has passed
//    (retention.ts). R2's lifecycle rules delete the bytes; this keeps D1 telling the
//    truth about them. It never deletes anything itself.
//
// Called by crons/sweep-stuck-jobs.ts every five minutes.

export type SweepResult = {
  failedRunning: string[];
  failedQueued: string[];
  expiredResults: string[];
  expiredUploads: string[];
};

export async function sweepStuckJobs(): Promise<SweepResult> {
  const { running, queued } = await failStuckJobs();

  // A running job may have left its sandbox behind, and memory is billed while it
  // exists. destroy() on a sandbox that is already gone is harmless.
  for (const jobId of running) {
    try {
      const sandbox = await getSandbox(sandboxIdFor(jobId));
      await sandbox.destroy();
    } catch (error) {
      // The job is already marked failed; a leftover sandbox stops on its own after
      // its inactivity timeout (10 minutes by default), so log and carry on.
      console.error(`sweep: could not destroy the sandbox of job ${jobId}:`, error);
    }
  }

  const expiredResults = await expireOldResults();
  const uploads = await expireOldUploads();
  return {
    failedRunning: running,
    failedQueued: queued,
    expiredResults,
    expiredUploads: [...uploads.complete, ...uploads.open],
  };
}
