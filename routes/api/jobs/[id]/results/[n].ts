import { defineHandler } from "void";
import { outputsBucket } from "../../../../../server/edge/buckets.ts";
import { requireCallerOrLink } from "../../../../../server/edge/auth.ts";
import { TEXTURES_READ } from "../../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../../server/edge/http.ts";
import { resultIndex, resultResponse } from "../../../../../server/services/results/download.ts";
import { getOwnedJob } from "../../../../../server/services/jobs/views.ts";

// GET /api/jobs/:id/results/:n   output number n (from 0) of a job, served like
// /api/jobs/:id/result, which is output 0. Same access rules, and 404 once expired.
export const GET = defineHandler(requireCallerOrLink(TEXTURES_READ, "get-result"), async (c) => {
  try {
    const job = await getOwnedJob(c.req.param("id") ?? "", c.get("caller"));
    const index = resultIndex(job.id, c.req.param("n") ?? "");
    const bucket = outputsBucket(c.env.OUTPUTS);
    return await resultResponse(job, c.req.header("range"), bucket, index);
  } catch (error) {
    return errorResponse(error);
  }
});
