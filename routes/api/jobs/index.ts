import { defineHandler } from "void";
import { queues } from "void/queues";
import { requireCaller } from "../../../server/auth.ts";
import { errorResponse, readJson } from "../../../server/http.ts";
import { submitJob, toJobView } from "../../../server/services/jobs.ts";

// POST /api/jobs  { inputs: [uploadId], outputs: [{ format?, usage?, container?, ... }] }
// Validates the request against the upload, stores the job and queues it (SPEC 8).
export const POST = defineHandler(requireCaller, async (c) => {
  try {
    const job = await submitJob(c.get("caller"), await readJson(c.req.raw));
    await queues.jobs.send({ jobId: job.id });
    return c.json(toJobView(job), 202);
  } catch (error) {
    return errorResponse(error);
  }
});
