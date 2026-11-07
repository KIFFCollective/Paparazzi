import { defineHandler } from "void";
import { outputsBucket } from "../../../../server/buckets.ts";
import { requireCaller } from "../../../../server/auth.ts";
import { errorResponse } from "../../../../server/http.ts";
import { resultResponse } from "../../../../server/services/download.ts";
import { getJob } from "../../../../server/services/jobs.ts";

// GET /api/jobs/:id/result   the output file, as an attachment, with Range support
export const GET = defineHandler(requireCaller, async (c) => {
  try {
    const job = await getJob(c.req.param("id") ?? "");
    return await resultResponse(job, c.req.header("range"), outputsBucket(c.env.OUTPUTS));
  } catch (error) {
    return errorResponse(error);
  }
});
