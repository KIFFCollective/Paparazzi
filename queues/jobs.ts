import { defineQueue } from "void";
import { UsageLimit } from "void/limits";
import { ApiError } from "../server/services/errors.ts";
import { type JobMessage, runJob } from "../server/services/run-job.ts";

// One job per invocation: a conversion can take minutes and owns a whole sandbox.
export const maxBatchSize = 1;
export const maxRetries = 3;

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
        // No sandbox capacity right now. The job is still `queued`, so try again later.
        message.retry({ delaySeconds: 30 });
        continue;
      }
      throw error;
    }
  }
});
