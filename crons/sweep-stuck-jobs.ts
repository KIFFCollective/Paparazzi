import { defineScheduled } from "void";
import { sweepStuckJobs } from "../server/services/jobs/sweep.ts";

// Every five minutes: fail jobs the queue lost and destroy their sandboxes, and mark
// uploads and results past their retention period `expired` (SPEC 8, retention.ts).
// Locally, schedules do not fire; trigger it with POST /__void/scheduled (Void docs,
// guide/jobs.md).
export const cron = "*/5 * * * *";

export default defineScheduled(async (_controller, env) => {
  const result = await sweepStuckJobs(env);
  const counts = [
    `${result.failedRunning.length} running jobs failed`,
    `${result.failedQueued.length} queued jobs failed`,
    `${result.expiredResults.length} results expired`,
    `${result.expiredUploads.length} uploads expired`,
  ];
  const total =
    result.failedRunning.length +
    result.failedQueued.length +
    result.expiredResults.length +
    result.expiredUploads.length;
  if (total > 0) console.log(`sweep: ${counts.join(", ")}`);
});
