import { defineScheduled } from "void";
import { sweepStuckJobs } from "../server/services/sweep.ts";

// Every five minutes: fail jobs the queue lost and destroy their sandboxes (SPEC 8).
// Locally, schedules do not fire; trigger it with POST /__void/scheduled (Void docs,
// guide/jobs.md).
export const cron = "*/5 * * * *";

export default defineScheduled(async () => {
  const result = await sweepStuckJobs();
  const count = result.failedRunning.length + result.failedQueued.length;
  if (count > 0) {
    console.log(
      `sweep: failed ${result.failedRunning.length} running and ` +
        `${result.failedQueued.length} queued jobs`,
    );
  }
});
