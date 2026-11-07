import { defineHandler } from "void";
import { requireCaller } from "../../../../server/auth.ts";
import { errorResponse } from "../../../../server/http.ts";
import { getJob, toJobView } from "../../../../server/services/jobs.ts";

// GET /api/jobs/:id   status, step results and, once succeeded, the result URL
export const GET = defineHandler(requireCaller, async (c) => {
  try {
    return c.json(toJobView(await getJob(c.req.param("id") ?? "")));
  } catch (error) {
    return errorResponse(error);
  }
});
