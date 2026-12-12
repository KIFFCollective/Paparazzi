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

/** A cubemap has six faces. Also the layer count of a cubemap made by ctt. */
export const CUBEMAP_FACES = 6;

/**
 * Largest cubemap face edge. Six faces together may not pass `MAX_TARGET_PIXELS`, the
 * same limit as any other prepared texture, so the face is the square root of a sixth of
 * it (3344).
 */
export const MAX_CUBEMAP_FACE_SIZE = Math.floor(Math.sqrt(MAX_TARGET_PIXELS / CUBEMAP_FACES));

/** A swizzle names one source for each of the four output channels (ctt `--swizzle`). */
export const SWIZZLE_LENGTH = 4;

/** `r`, `g`, `b` and `a` copy that source channel; `0` and `1` write a constant. */
export const SWIZZLE_CHARACTERS = "rgba01";

/**
 * The swizzle that makes the BC3nm normal map layout from an RG normal map: red is
 * cleared, green stays, blue is a copy of green, and alpha takes the red (X) channel.
 */
export const BC3NM_SWIZZLE = "0ggr";
