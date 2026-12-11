import { defineHandler } from "void";
import { requireCaller } from "../../../server/auth.ts";
import { TEXTURES_CONVERT } from "../../../server/permissions.ts";
import { errorResponse, readJson } from "../../../server/http.ts";
import { submitJob, toJobView } from "../../../server/services/jobs.ts";

// POST /api/jobs  { inputs: [uploadId], outputs: [{ format?, usage?, container?, ... }] }
// Validates the request against the upload, stores the job and queues it (SPEC 8).
// Needs textures:convert: submitting spends sandbox time.
export const POST = defineHandler(requireCaller(TEXTURES_CONVERT), async (c) => {
  try {
    const job = await submitJob(c.get("caller"), c.get("orgId"), await readJson(c.req.raw));
    return c.json(toJobView(job), 202);
  } catch (error) {
    return errorResponse(error);
  }
});
