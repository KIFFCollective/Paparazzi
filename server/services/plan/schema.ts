import { z } from "zod";
import {
  MAX_CUBEMAP_FACE_SIZE,
  MAX_OUTPUTS,
  MAX_TARGET_DIMENSION,
  MAX_UPLOAD_BYTES,
  SWIZZLE_CHARACTERS,
  SWIZZLE_LENGTH,
} from "./limits.ts";
import { FITS, POWER_OF_TWO_METHODS, POWER_OF_TWO_MODES } from "./prepare.ts";
import { EXPOSED_PRESET_NAMES } from "./preset-table.ts";
import { USAGES } from "./types.ts";

// The shapes of the requests, and the lists of values an output may name (docs/SPEC.md 7).
// zod checks the shape here. Whether the values fit a given source is decided in resolve.ts.

export const QUALITIES = ["fast", "normal", "high"] as const;
export const MIP_FILTERS = ["triangle", "catmull-rom", "gaussian", "lanczos3"] as const;
export const COLOR_SPACES = ["srgb", "linear"] as const;
export const ALPHA_MODES = ["straight", "premultiplied", "opaque"] as const;
export const SUPERCOMPRESSIONS = ["none", "zstd", "zlib"] as const;
export const FRAME_MODES = ["array", "first"] as const;
export const CUBEMAP_LAYOUTS = ["cross", "strip", "panorama"] as const;
export const NORMAL_LAYOUTS = ["rg", "bc3nm"] as const;
export const COMPRESSIONS = ["none", "lzma"] as const;

export type Quality = (typeof QUALITIES)[number];
export type MipFilter = (typeof MIP_FILTERS)[number];
export type ColorSpace = (typeof COLOR_SPACES)[number];
export type AlphaMode = (typeof ALPHA_MODES)[number];
export type Supercompression = (typeof SUPERCOMPRESSIONS)[number];
export type FrameMode = (typeof FRAME_MODES)[number];
export type CubemapLayout = (typeof CUBEMAP_LAYOUTS)[number];
export type NormalLayout = (typeof NORMAL_LAYOUTS)[number];
export type Compression = (typeof COMPRESSIONS)[number];

// --- Request shapes -------------------------------------------------------------

export const outputSpecSchema = z.strictObject({
  // Named defaults (presets.ts). Every other field overrides what the preset would fill in.
  preset: z.enum(EXPOSED_PRESET_NAMES).optional(),
  // A plain string here, checked against the catalog in resolveOutput, so that formats
  // v1 does not write get their specific reason instead of a generic enum error.
  format: z.string().optional(),
  usage: z.enum(USAGES).optional(),
  container: z.enum(["dds", "ktx2"]).optional(),
  quality: z.enum(QUALITIES).optional(),
  mipmaps: z.boolean().optional(),
  mipFilter: z.enum(MIP_FILTERS).optional(),
  colorSpace: z.enum(COLOR_SPACES).optional(),
  alpha: z.enum(ALPHA_MODES).optional(),
  supercompression: z.enum(SUPERCOMPRESSIONS).optional(),
  frames: z.enum(FRAME_MODES).optional(),
  cubemap: z.enum(CUBEMAP_LAYOUTS).optional(),
  flipY: z.boolean().optional(),
  // The prepare step (SPEC 3.4). Whole numbers from 1 up to the largest texture side.
  maxSize: targetSide().optional(),
  width: targetSide().optional(),
  height: targetSide().optional(),
  fit: z.enum(FITS).optional(),
  powerOfTwo: z.enum(POWER_OF_TWO_MODES).optional(),
  powerOfTwoMethod: z.enum(POWER_OF_TWO_METHODS).optional(),
  // Channels and cubemap size (SPEC 3.4). Checked against the other fields in resolveOutput.
  swizzle: swizzleString().optional(),
  normalLayout: z.enum(NORMAL_LAYOUTS).optional(),
  cubemapFaceSize: z
    .int("cubemapFaceSize must be a whole number.")
    .min(1, "cubemapFaceSize must be at least 1.")
    .max(
      MAX_CUBEMAP_FACE_SIZE,
      `cubemapFaceSize is limited to ${MAX_CUBEMAP_FACE_SIZE} pixels, so the float projection stays within memory limits.`,
    )
    .optional(),
  // A last step on the finished file: a plain .lzma around the DDS or KTX2 (SPEC 3.2).
  compression: z.enum(COMPRESSIONS).optional(),
});

/**
 * Exactly four characters, each one of `rgba01`. Checked here so nothing else reaches
 * the ctt command line (AGENTS.md).
 */
function swizzleString() {
  const allowed = new RegExp(`^[${SWIZZLE_CHARACTERS}]{${SWIZZLE_LENGTH}}$`);
  return z
    .string()
    .regex(
      allowed,
      `swizzle must be exactly ${SWIZZLE_LENGTH} characters, each one of "${SWIZZLE_CHARACTERS}" (lower case).`,
    );
}

/** A side length: a whole number, at least 1, at most the largest texture side. */
function targetSide() {
  return z
    .int("Sizes must be whole numbers.")
    .min(1, "Sizes must be at least 1.")
    .max(MAX_TARGET_DIMENSION, `Sizes are limited to ${MAX_TARGET_DIMENSION} pixels.`);
}

export type OutputSpec = z.infer<typeof outputSpecSchema>;

export const submitJobSchema = z.strictObject({
  // Lists from the start so batches and multi-file inputs can be added later without
  // breaking clients. One input for now (DECISIONS 2026-11-06).
  inputs: z.array(z.uuid()).length(1, "v1 takes exactly one input per job."),
  outputs: z
    .array(outputSpecSchema)
    .min(1, "A job needs at least one output.")
    .max(MAX_OUTPUTS, `A job writes at most ${MAX_OUTPUTS} outputs.`),
});

export type SubmitJobRequest = z.infer<typeof submitJobSchema>;

export const createUploadSchema = z.strictObject({
  fileName: z.string().min(1).max(255),
  size: z
    .int()
    .positive()
    .max(MAX_UPLOAD_BYTES, `Uploads are limited to ${MAX_UPLOAD_BYTES} bytes for now.`),
});

export type CreateUploadRequest = z.infer<typeof createUploadSchema>;

// Arguments of the MCP tools that name one upload or job. Over HTTP the ID is in the path.
export const uploadIdSchema = z.strictObject({ uploadId: z.uuid() });
export const jobIdSchema = z.strictObject({ jobId: z.uuid() });
