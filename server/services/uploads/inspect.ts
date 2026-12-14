import type { Upload } from "../../../db/schema.ts";
import { ApiError } from "../data/errors.ts";
import type { Caller } from "../data/ownership.ts";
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

/**
 * How much of a PNG is read to find its frame count: an APNG says so in a chunk before the
 * image data, which a colour profile or text can push well past the sniffed bytes.
 */
const PNG_HEAD_BYTES = 64 * 1024;

/** How long a failed read of the dimensions is remembered before it is tried again. */
const FAILED_READ_SECONDS = 60 * 60;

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
  /** True when a job may treat the file as an animation: GIF and animated WebP. */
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
  const headBytes = upload.kind === "png" ? PNG_HEAD_BYTES : SNIFF_BYTES;
  const head = await bucket.get(upload.objectKey, {
    range: { offset: 0, length: Math.min(headBytes, upload.size) },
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
  // Jobs treat every PNG as a still image, so an APNG stays mayBeAnimated false, as
  // submit_job sees it. Its frame count alone would suggest otherwise.
  if (info.kind === "png" && (info.frames ?? 1) > 1) {
    info.notes.push(
      `This is an APNG with ${info.frames} frames. A job treats it as a still image and ` +
        "converts only its default image. For all frames, upload a GIF or animated WebP.",
    );
  }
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
  const found = await dimensionsOf(upload, bucket, images);
  if (found.width !== undefined) info.width = found.width;
  if (found.height !== undefined) info.height = found.height;
  if (found.note) info.notes.push(found.note);
}

/** What one read of the whole file gave, as it is stored. */
type Dimensions = {
  width?: number;
  height?: number;
  note?: string;
  /** Unix time after which a failed read is tried again. A successful one is kept. */
  retryAt?: number;
};

/**
 * The binding has to read the whole file, so the answer is stored next to it and the file
 * is read once, however often it is inspected. It sits under `uploads/`, so the lifecycle
 * rule deletes it too.
 *
 * Tradeoff, flagged: a failure that would have passed a moment later is also remembered,
 * for an hour. Calls that arrive together before the first answer is stored each read the
 * file.
 */
async function dimensionsOf(
  upload: Upload,
  bucket: R2Bucket,
  images: unknown,
): Promise<Dimensions> {
  const key = `uploads/${upload.id}/info.json`;
  const now = Math.floor(Date.now() / 1000);
  const stored = await bucket.get(key);
  if (stored) {
    const known = await stored.json<Dimensions>();
    if (known.retryAt === undefined || now < known.retryAt) return known;
  }
  const read = await readDimensions(upload, bucket, images, now);
  // Not storing it only means the next call reads the file again.
  await bucket.put(key, JSON.stringify(read)).catch((error: unknown) => {
    console.warn(`The dimensions of upload ${upload.id} could not be stored: ${String(error)}`);
  });
  return read;
}

async function readDimensions(
  upload: Upload,
  bucket: R2Bucket,
  images: unknown,
  now: number,
): Promise<Dimensions> {
  try {
    const file = await bucket.get(upload.objectKey);
    if (!file) throw new Error("The file is missing.");
    const { width, height } = await (images as ImagesInfo).info(file.body);
    return { width, height };
  } catch (error) {
    // The stored facts still answer, so no error here fails the call.
    const code = (error as { code?: unknown } | undefined)?.code;
    const note =
      code === IMAGES_LIMIT_REACHED
        ? "Width and height are unavailable: Cloudflare Images' monthly free limit is reached."
        : "Width and height could not be read.";
    return { note, retryAt: now + FAILED_READ_SECONDS };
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
    const frames = pngFrames(head);
    if (frames !== undefined) facts.frames = frames;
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

/**
 * Walks a PNG's chunks to the first of `acTL` (an APNG, which names its frame count) and
 * `IDAT` (the image data, which `acTL` must come before). Undefined when the bytes read
 * reach neither.
 */
function pngFrames(head: Uint8Array): number | undefined {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  // Past the 8-byte signature; each chunk is a length, a type, the data and a CRC.
  for (let at = 8; at + 8 <= head.length; at += 12 + view.getUint32(at)) {
    const type = String.fromCharCode(...head.subarray(at + 4, at + 8));
    if (type === "IDAT") return 1;
    if (type === "acTL") return at + 12 <= head.length ? view.getUint32(at + 8) : undefined;
  }
  return undefined;
}
