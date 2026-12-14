import { defineHandler } from "void";
import { uploadsBucket } from "../../../../../server/edge/buckets.ts";
import { requireCallerOrLink } from "../../../../../server/edge/auth.ts";
import { TEXTURES_CONVERT } from "../../../../../server/edge/permissions.ts";
import { errorResponse } from "../../../../../server/edge/http.ts";
import { uploadPart } from "../../../../../server/services/uploads/uploads.ts";

// PUT /api/uploads/:id/parts/:n   raw bytes, with Content-Length
// Parts may be sent in parallel and retried; a retry replaces the earlier attempt
// (textures:convert, like every upload write, or a signed link from the MCP tools).
export const PUT = defineHandler(requireCallerOrLink(TEXTURES_CONVERT, "put-parts"), async (c) => {
  try {
    const lengthHeader = c.req.header("content-length");
    const contentLength = lengthHeader === undefined ? undefined : Number(lengthHeader);
    const result = await uploadPart(
      c.req.param("id") ?? "",
      c.get("caller"),
      Number(c.req.param("n") ?? ""),
      contentLength,
      c.req.raw.body,
      uploadsBucket(c.env.UPLOADS),
    );
    return c.json(result);
  } catch (error) {
    return errorResponse(error);
  }
});
