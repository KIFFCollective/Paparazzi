import { defineHandler } from "void";
import { requireCaller } from "../../../../server/auth.ts";
import { TEXTURES_READ } from "../../../../server/permissions.ts";
import { errorResponse } from "../../../../server/http.ts";
import { getOwnedJob, toJobView } from "../../../../server/services/jobs/jobs.ts";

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
