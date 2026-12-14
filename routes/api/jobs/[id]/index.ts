import { defineHandler } from "void";
import { requireCaller } from "../../../../server/edge/auth.ts";
import { TEXTURES_READ } from "../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../server/edge/http.ts";
import { getOwnedJob, toJobView } from "../../../../server/services/jobs/views.ts";

// GET /api/jobs/:id   status, step results and, once succeeded, the result URL.
// The caller's jobs only: a missing job and another owner's answer the same 404
// (textures:read).
export const GET = defineHandler(requireCaller(TEXTURES_READ), async (c) => {
  try {
    return c.json(toJobView(await getOwnedJob(c.req.param("id") ?? "", c.get("caller"))));
  } catch (error) {
    return errorResponse(error);
  }
});
