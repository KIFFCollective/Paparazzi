import { defineHandler } from "void";
import { uploadsBucket } from "../../../server/edge/buckets.ts";
import { requireCaller } from "../../../server/edge/auth.ts";
import { TEXTURES_CONVERT } from "../../../server/edge/permissions.ts";
import { errorResponse, readJson } from "../../../server/edge/http.ts";
import { fromZodError } from "../../../server/services/data/errors.ts";
import { createUploadSchema } from "../../../server/services/plan/options.ts";
import { createUpload, toUploadView } from "../../../server/services/uploads/uploads.ts";

// POST /api/uploads  { fileName, size }
// Starts a multipart upload (SPEC 7.1). The answer says how many parts to send, how
// big each must be, and where to PUT them. Needs textures:convert (bouncer.permissions.json).
export const POST = defineHandler(requireCaller(TEXTURES_CONVERT), async (c) => {
  try {
    const parsed = createUploadSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) throw fromZodError(parsed.error);
    const upload = await createUpload(c.get("caller"), parsed.data, uploadsBucket(c.env.UPLOADS));
    return c.json(toUploadView(upload), 201);
  } catch (error) {
    return errorResponse(error);
  }
});
