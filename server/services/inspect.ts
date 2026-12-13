import type { Upload } from "../../db/schema.ts";
import { ApiError } from "./errors.ts";
import type { Caller } from "./ownership.ts";
import { SNIFF_BYTES } from "./sniff.ts";
import { getOwnedUpload, refuseExpiredUpload } from "./uploads.ts";

// What a complete upload holds, answered in milliseconds without a sandbox
// (docs/SPEC.md 7.3). Dimensions come from the Cloudflare Images binding's `.info()`,
// which is not billed, for web formats up to 20 MB. Everything else is what was sniffed
// at completion, plus what the first bytes say plainly.

/** The kinds the Images binding reads (Cloudflare's limits page; AVIF may be refused). */
const WEB_KINDS: readonly string[] = ["png", "jpeg", "gif", "webp", "avif"];

/** The binding accepts at most 20 MB. */
export const MAX_INFO_BYTES = 20 * 1000 * 1000;

/** Cloudflare's error for a used-up free plan. */
const IMAGES_LIMIT_REACHED = 9422;

/** The one method of the `images` binding that is used here. */
type ImagesInfo = {
  info(stream: ReadableStream): Promise<{ width?: number; height?: number }>;
};

export type UploadInfo = {
  uploadId: string;
  fileName: string;
  kind: string;
  dynamicRange: string;
  /** Size of the file in bytes. */
  bytes: number;
  width?: number;
  height?: number;
  /** Present only when the file's first bytes settle it. */
  alpha?: boolean;
  frames?: number;
  /** True when the file may hold several frames. */
  mayBeAnimated: boolean;
  /** Why something is missing. */
  notes: string[];
};

export async function inspectUpload(
  id: string,
  caller: Caller,
  bucket: R2Bucket,
  images: unknown,
): Promise<UploadInfo> {
  const upload = await getOwnedUpload(id, caller);
  refuseExpiredUpload(upload);
  if (upload.status !== "complete" || !upload.kind || !upload.dynamicRange) {
    throw new ApiError(
      "conflict",
      `Upload ${id} is ${upload.status}; only complete uploads can be inspected.`,
    );
  }
  const head = await bucket.get(upload.objectKey, {
    range: { offset: 0, length: Math.min(SNIFF_BYTES, upload.size) },
  });
  if (!head) throw new ApiError("not_found", `The file of upload ${id} has expired or is missing.`);

  const info: UploadInfo = {
    uploadId: upload.id,
    fileName: upload.fileName,
    kind: upload.kind,
    dynamicRange: upload.dynamicRange,
    bytes: upload.size,
    mayBeAnimated: upload.mayBeAnimated ?? false,
    ...headerFacts(upload.kind, new Uint8Array(await head.arrayBuffer()), upload.mayBeAnimated),
    notes: [],
  };
  await addDimensions(info, upload, bucket, images);
  return info;
}

async function addDimensions(
  info: UploadInfo,
  upload: Upload,
  bucket: R2Bucket,
  images: unknown,
): Promise<void> {
  if (!WEB_KINDS.includes(info.kind)) {
    info.notes.push(`Width and height of ${info.kind} files are read only when a job runs.`);
    return;
  }
  if (upload.size > MAX_INFO_BYTES) {
    info.notes.push("Width and height are read only for files up to 20 MB.");
    return;
  }
  try {
    const file = await bucket.get(upload.objectKey);
    if (!file) throw new Error("The file is missing.");
    const { width, height } = await (images as ImagesInfo).info(file.body);
    if (width !== undefined) info.width = width;
    if (height !== undefined) info.height = height;
  } catch (error) {
    // The stored facts still answer, so no error here fails the call.
    const code = (error as { code?: unknown } | undefined)?.code;
    info.notes.push(
      code === IMAGES_LIMIT_REACHED
        ? "Width and height are unavailable: Cloudflare Images' monthly free limit is reached."
        : "Width and height could not be read.",
    );
  }
}

/**
 * Alpha and frame count where the first bytes settle them. `.info()` reports neither.
 * A palette or greyscale PNG may carry transparency in a later chunk, so it is left out.
 */
export function headerFacts(
  kind: string,
  head: Uint8Array,
  mayBeAnimated: boolean | null,
): { alpha?: boolean; frames?: number } {
  const facts: { alpha?: boolean; frames?: number } = {};
  if (kind === "png") {
    // IHDR's colour type: 4 is grey with alpha, 6 is colour with alpha.
    if (head[25] === 4 || head[25] === 6) facts.alpha = true;
    facts.frames = 1;
  }
  if (kind === "jpeg") {
    facts.alpha = false;
    facts.frames = 1;
  }
  if (kind === "webp") {
    const chunk = String.fromCharCode(...head.subarray(12, 16));
    if (chunk === "VP8 ") facts.alpha = false;
    if (chunk === "VP8X" && head.length > 20) facts.alpha = (head[20] & 0x10) !== 0;
    if (!mayBeAnimated) facts.frames = 1;
  }
  return facts;
}
