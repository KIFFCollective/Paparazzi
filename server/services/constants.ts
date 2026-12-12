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
