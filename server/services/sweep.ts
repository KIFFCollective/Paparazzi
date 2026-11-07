import { getSandbox } from "void/sandbox";
import { sandboxIdFor } from "./convert.ts";
import { failStuckJobs } from "./jobs.ts";

// The sweeper (docs/SPEC.md 8). Void sets no dead-letter queue, so D1 is the source of
// truth and this is the safety net for jobs the queue lost: a consumer that crashed or
// ran out of time, a message whose retries ran out, a send that failed. It only fails
// stuck jobs; nothing here expires old jobs or uploads (DECISIONS 2026-11-07).
//
// Called by crons/sweep-stuck-jobs.ts every five minutes.

export type SweepResult = { failedRunning: string[]; failedQueued: string[] };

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
  return { failedRunning: running, failedQueued: queued };
}
