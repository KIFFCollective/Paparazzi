import { defineQueue } from "void";
import { UsageLimit } from "void/limits";
import { ApiError } from "../server/services/data/errors.ts";
import { type JobMessage, runJob } from "../server/services/jobs/run.ts";

// The job queue's consumer (docs/SPEC.md 8). Lifecycle of a job:
//
//   queued --claim--> running --> succeeded | failed
//              ^          |
//              +----------+  no sandbox capacity: handed back, retried later
//
// The sweeper (crons/sweep-stuck-jobs.ts) fails jobs left `running` by a consumer that
// died, and jobs left `queued` after their message ran out of retries.

// One job per invocation: a conversion can take minutes and owns a whole sandbox.
export const maxBatchSize = 1;

// Retries are for "no sandbox free right now" and for errors before the job is claimed
// (D1 briefly unavailable). 30 retries a minute apart keep a job waiting for about half
// an hour, inside the sweeper's one-hour limit for queued jobs (QUEUED_TIMEOUT_S).
export const maxRetries = 30;
export const retryDelay = 60; // seconds, for messages retried because the handler threw

export default defineQueue<JobMessage>(async (batch, env) => {
  for (const message of batch.messages) {
    try {
      await runJob(message.body.jobId, { UPLOADS: env.UPLOADS, OUTPUTS: env.OUTPUTS });
      message.ack();
    } catch (error) {
      if (error instanceof ApiError && error.code === "not_found") {
        // Nothing to do for a job row that does not exist; retrying will not help.
        message.ack();
        continue;
      }
      if (error instanceof UsageLimit) {
        // No sandbox capacity right now. The job is `queued` again, so try later.
        message.retry({ delaySeconds: retryDelay });
        continue;
      }
      // Anything else is retried by the queue. If the job was already claimed, the
      // retry finds it `running` and stops; the sweeper then fails it.
      throw error;
    }
  }
});
