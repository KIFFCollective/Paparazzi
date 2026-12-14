/** Most files one job may write, counting the phone file a preset adds. */
export const MAX_OUTPUTS = 4;

/**
 * Most bytes all of a job's files may hold together. R2's single `put` limit (5 GiB minus
 * 5 MiB) was already the limit for one file, and several outputs do not raise it.
 */
export const MAX_JOB_OUTPUT_BYTES = 5 * 1024 * 1024 * 1024 - 5 * 1024 * 1024;

// Numeric limits for the prepare step (docs/SPEC.md 3.4), named once so the schema, the
// rules, the cost check and the format list all read the same value.

/**
 * Longest side a prepared texture may have. 16384 is the largest texture size most GPUs
 * and engines accept; a request for more could never be used.
 */
export const MAX_TARGET_DIMENSION = 16384;

/**
 * Most pixels one prepared image may have (8192 x 8192). The sides alone would allow
 * 16384 x 16384, which is four times this and would need several gigabytes in the
 * encoder; with this cap a one-pixel input cannot be upscaled into that.
 */
export const MAX_TARGET_PIXELS = 8192 * 8192;

/**
 * Most pixels a source may have, summed over animation frames, when the job resizes it:
 * four times the target limit. A valid 60000 x 60000 solid PNG is a few megabytes but
 * decodes to 3.6 billion pixels, so the limit is on the measured size, not the file size.
 */
export const MAX_SOURCE_PIXELS = 4 * MAX_TARGET_PIXELS;

/**
 * Most pixels a job decodes to look for transparency (alpha.ts), over all layers and
 * frames. Each takes 16 bytes of disk, so 4 GiB at most. An output past it is encoded
 * without the scan and says so in a warning, rather than failing a job that converts.
 */
export const MAX_SCAN_PIXELS = MAX_SOURCE_PIXELS;

/** A cubemap has six faces. Also the layer count of a cubemap made by ctt. */
export const CUBEMAP_FACES = 6;

/** Bytes of one pixel in the float cubemap ctt makes first: four 32-bit channels. */
export const FLOAT_BYTES_PER_PIXEL = 16;

/**
 * Most memory the float faces of a panorama projection may take (512 MiB). ctt holds six
 * rgba32float faces before it encodes, so this bounds `cubemapFaceSize` (2364).
 */
export const MAX_PROJECTION_BYTES = 512 * 1024 * 1024;

/**
 * Largest cubemap face edge: the smaller of two limits. Six faces may not pass
 * `MAX_TARGET_PIXELS` (3344 a side), and the six float faces of the projection may not pass
 * `MAX_PROJECTION_BYTES` (2364 a side), which is the one that applies.
 */
export const MAX_CUBEMAP_FACE_SIZE = Math.floor(
  Math.sqrt(
    Math.min(MAX_TARGET_PIXELS, MAX_PROJECTION_BYTES / FLOAT_BYTES_PER_PIXEL) / CUBEMAP_FACES,
  ),
);

/** A swizzle names one source for each of the four output channels (ctt `--swizzle`). */
export const SWIZZLE_LENGTH = 4;

/** `r`, `g`, `b` and `a` copy that source channel; `0` and `1` write a constant. */
export const SWIZZLE_CHARACTERS = "rgba01";

/**
 * The swizzle that makes the BC3nm normal map layout from an RG normal map: red is
 * cleared, green stays, blue is a copy of green, and alpha takes the red (X) channel.
 */
export const BC3NM_SWIZZLE = "0ggr";
