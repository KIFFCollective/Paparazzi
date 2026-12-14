import type { Job } from "../../../db/schema.ts";
import { requireReadableResult } from "./download.ts";
import { ApiError } from "../data/errors.ts";
import type { PreviewOf } from "../plan/preview-plan.ts";
import { previewKey } from "./retention.ts";

// Reading a job's preview (docs/SPEC.md 7.3), for the HTTP route and the get_preview
// tool alike. It follows the result's rules: the caller of this module has checked the
// owner, nothing is read once the job expired, and it is served as an attachment with
// `nosniff`.

/** What each kind of preview shows, said in the same words by both interfaces. */
export const PREVIEW_OF_NOTES: Record<PreviewOf, string> = {
  texture: "The preview shows the encoded texture, decoded, with its compression artifacts.",
  source:
    "The preview shows the image given to the encoder, not the encoded texture, so it has no " +
    "compression artifacts, channel swizzle or cubemap projection.",
};

export type Preview = { of: PreviewOf; bytes: Uint8Array };

export async function readPreview(job: Job, outputs: R2Bucket): Promise<Preview> {
  requireReadableResult(job);
  const object = await outputs.get(previewKey(job.id));
  if (!object) throw new ApiError("not_found", `Job ${job.id} has no preview.`);
  return {
    // Anything unexpected is described as the weaker claim.
    of: object.customMetadata?.of === "texture" ? "texture" : "source",
    bytes: new Uint8Array(await object.arrayBuffer()),
  };
}

export async function previewResponse(job: Job, outputs: R2Bucket): Promise<Response> {
  const preview = await readPreview(job, outputs);
  return new Response(preview.bytes as BodyInit, {
    headers: {
      "Content-Type": "image/webp",
      "Content-Disposition": `attachment; filename="${job.id}-preview.webp"`,
      "Content-Length": String(preview.bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Paparazzi-Preview-Of": preview.of,
    },
  });
}
