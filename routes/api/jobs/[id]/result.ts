import { defineHandler } from "void";
import { outputsBucket } from "../../../../server/buckets.ts";
import { requireCaller } from "../../../../server/auth.ts";
import { TEXTURES_READ } from "../../../../server/permissions.ts";
import { errorResponse } from "../../../../server/http.ts";
import { resultResponse } from "../../../../server/services/download.ts";
import { getOwnedJob } from "../../../../server/services/jobs.ts";

// GET /api/jobs/:id/result   the output file, as an attachment, with Range support.
// The caller's jobs only: a missing job and another owner's answer the same 404
// (textures:read).
export const GET = defineHandler(requireCaller(TEXTURES_READ), async (c) => {
  try {
    const job = await getOwnedJob(c.req.param("id") ?? "", c.get("caller"));
    return await resultResponse(job, c.req.header("range"), outputsBucket(c.env.OUTPUTS));
  } catch (error) {
    return errorResponse(error);
  }
});
