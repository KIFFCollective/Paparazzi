import { defineHandler } from "void";
import { outputsBucket } from "../../../../server/edge/buckets.ts";
import { requireCallerOrLink } from "../../../../server/edge/auth.ts";
import { TEXTURES_READ } from "../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../server/edge/http.ts";
import { resultResponse } from "../../../../server/services/results/download.ts";
import { getOwnedJob } from "../../../../server/services/jobs/views.ts";

// GET /api/jobs/:id/result   the output file, as an attachment, with Range support.
// The caller's jobs only: a missing job and another owner's answer the same 404
// (textures:read), or a signed link from the get_result MCP tool.
export const GET = defineHandler(requireCallerOrLink(TEXTURES_READ, "get-result"), async (c) => {
  try {
    const job = await getOwnedJob(c.req.param("id") ?? "", c.get("caller"));
    return await resultResponse(job, c.req.header("range"), outputsBucket(c.env.OUTPUTS));
  } catch (error) {
    return errorResponse(error);
  }
});
