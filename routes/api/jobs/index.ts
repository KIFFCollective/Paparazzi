import { defineHandler } from "void";
import { requireCaller } from "../../../server/edge/auth.ts";
import { TEXTURES_CONVERT } from "../../../server/edge/permissions.ts";
import { errorResponse, readJson } from "../../../server/edge/http.ts";
import { submitJob } from "../../../server/services/jobs/submit.ts";
import { toJobView } from "../../../server/services/jobs/views.ts";

// POST /api/jobs  { inputs: [uploadId], outputs: [{ format?, usage?, container?, ... }] }
// Validates the request against the upload, stores the job and queues it (SPEC 8).
// Needs textures:convert: submitting spends sandbox time.
export const POST = defineHandler(requireCaller(TEXTURES_CONVERT), async (c) => {
  try {
    const job = await submitJob(c.get("caller"), await readJson(c.req.raw), "http");
    return c.json(toJobView(job), 202);
  } catch (error) {
    return errorResponse(error);
  }
});
