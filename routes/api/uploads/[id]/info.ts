import { defineHandler } from "void";
import { uploadsBucket } from "../../../../server/edge/buckets.ts";
import { requireCaller } from "../../../../server/edge/auth.ts";
import { TEXTURES_READ } from "../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../server/edge/http.ts";
import { inspectUpload } from "../../../../server/services/uploads/inspect.ts";

// GET /api/uploads/:id/info   what a complete upload holds: type, size and, for web
// formats, width and height. The caller's uploads only (textures:read).
export const GET = defineHandler(requireCaller(TEXTURES_READ), async (c) => {
  try {
    const info = await inspectUpload(
      c.req.param("id") ?? "",
      c.get("caller"),
      uploadsBucket(c.env.UPLOADS),
      (c.env as { IMAGES?: unknown }).IMAGES,
    );
    return c.json(info);
  } catch (error) {
    return errorResponse(error);
  }
});
