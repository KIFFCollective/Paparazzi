import { defineHandler } from "void";
import { uploadsBucket } from "../../../../server/edge/buckets.ts";
import { requireCaller } from "../../../../server/edge/auth.ts";
import { TEXTURES_READ, TEXTURES_CONVERT } from "../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../server/edge/http.ts";
import {
  abortUpload,
  getOwnedUpload,
  toUploadView,
} from "../../../../server/services/uploads/uploads.ts";

// GET /api/uploads/:id     the upload's status (its owner's only; textures:read)
// DELETE /api/uploads/:id  aborts an open upload owned by the caller (textures:convert)
export const GET = defineHandler(requireCaller(TEXTURES_READ), async (c) => {
  try {
    return c.json(toUploadView(await getOwnedUpload(c.req.param("id") ?? "", c.get("caller"))));
  } catch (error) {
    return errorResponse(error);
  }
});

export const DELETE = defineHandler(requireCaller(TEXTURES_CONVERT), async (c) => {
  try {
    const upload = await abortUpload(
      c.req.param("id") ?? "",
      c.get("caller"),
      uploadsBucket(c.env.UPLOADS),
    );
    return c.json(toUploadView(upload));
  } catch (error) {
    return errorResponse(error);
  }
});
