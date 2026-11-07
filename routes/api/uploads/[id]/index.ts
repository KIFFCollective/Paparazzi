import { defineHandler } from "void";
import { uploadsBucket } from "../../../../server/buckets.ts";
import { requireCaller } from "../../../../server/auth.ts";
import { errorResponse } from "../../../../server/http.ts";
import { abortUpload, getUpload, toUploadView } from "../../../../server/services/uploads.ts";

// GET /api/uploads/:id     the upload's status
// DELETE /api/uploads/:id  aborts an open upload
export const GET = defineHandler(requireCaller, async (c) => {
  try {
    return c.json(toUploadView(await getUpload(c.req.param("id") ?? "")));
  } catch (error) {
    return errorResponse(error);
  }
});

export const DELETE = defineHandler(requireCaller, async (c) => {
  try {
    const upload = await abortUpload(c.req.param("id") ?? "", uploadsBucket(c.env.UPLOADS));
    return c.json(toUploadView(upload));
  } catch (error) {
    return errorResponse(error);
  }
});
