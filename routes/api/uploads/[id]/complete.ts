import { defineHandler } from "void";
import { uploadsBucket } from "../../../../server/edge/buckets.ts";
import { requireCaller } from "../../../../server/edge/auth.ts";
import { TEXTURES_CONVERT } from "../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../server/edge/http.ts";
import { completeUpload, toUploadView } from "../../../../server/services/uploads/uploads.ts";

// POST /api/uploads/:id/complete
// Joins the parts, checks the size and sniffs the file type. Only complete uploads can
// be used in a job; only the upload's owner can complete it (textures:convert).
export const POST = defineHandler(requireCaller(TEXTURES_CONVERT), async (c) => {
  try {
    const upload = await completeUpload(
      c.req.param("id") ?? "",
      c.get("caller"),
      uploadsBucket(c.env.UPLOADS),
    );
    return c.json(toUploadView(upload));
  } catch (error) {
    return errorResponse(error);
  }
});
