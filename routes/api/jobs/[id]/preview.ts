import { defineHandler } from "void";
import { outputsBucket } from "../../../../server/edge/buckets.ts";
import { requireCaller } from "../../../../server/edge/auth.ts";
import { TEXTURES_READ } from "../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../server/edge/http.ts";
import { getOwnedJob } from "../../../../server/services/jobs/views.ts";
import { previewResponse } from "../../../../server/services/results/preview.ts";

// GET /api/jobs/:id/preview   a small WebP of the job's first output, as an attachment.
// The Paparazzi-Preview-Of header says whether it shows the texture or the source.
// The caller's jobs only, and nothing once the job expired (textures:read).
export const GET = defineHandler(requireCaller(TEXTURES_READ), async (c) => {
  try {
    const job = await getOwnedJob(c.req.param("id") ?? "", c.get("caller"));
    return await previewResponse(job, outputsBucket(c.env.OUTPUTS));
  } catch (error) {
    return errorResponse(error);
  }
});
