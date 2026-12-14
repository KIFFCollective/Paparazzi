// Warnings about a finished texture that the caller should act on. A warning never fails
// a job and never changes the output. Plain functions, unit tested in
// test/warnings.test.ts.

/** Marks a stored note as a warning, so the job view can list warnings on their own. */
export const WARNING_PREFIX = "Warning: ";

/** Every BC format stores 4x4 pixel blocks. */
const BC_BLOCK = 4;

/** True for bc1 to bc7, including bc6h and the signed variants. */
export function isBcFormat(format: string): boolean {
  return /^bc\d/.test(format);
}

/**
 * The warning for a block compressed output whose base size is not a whole number of
 * blocks, or undefined when there is nothing to say. We report it and do not pad or
 * resize: that would change the caller's image and its texture coordinates.
 */
export function blockSizeWarning(
  format: string,
  size: { width: number; height: number },
): string | undefined {
  const { width, height } = size;
  if (!isBcFormat(format) || (width % BC_BLOCK === 0 && height % BC_BLOCK === 0)) {
    return undefined;
  }
  return (
    `${WARNING_PREFIX}the ${format} output is ${width}x${height}, and its width and height ` +
    `are not both multiples of ${BC_BLOCK}. Some engines, including Direct3D 11, reject ` +
    "block compressed textures of this size. The image was not padded or resized: if your " +
    "engine rejects it, resize the source and convert it again."
  );
}

/** ctt's encoders for these write the same file at "fast", "normal" and "high". */
const ONE_QUALITY = ["bc3", "bc4s", "bc5s", "etc2_rgba", "eac_r", "eac_rg"];

/** For these only "high" differs from "normal". */
const NO_FAST = ["bc1", "bc2", "bc4", "bc5"];

/**
 * The warning for a quality the caller asked for that changes nothing, or undefined.
 * "normal" is the default, so it never warns. etc1 and etc2_rgb are left out: whether
 * their levels differ depends on the image.
 */
export function qualityWarning(
  format: string,
  quality: string,
  range: "sdr" | "hdr" | "uncompressed",
): string | undefined {
  if (quality === "normal") return undefined;
  const ignored =
    range === "uncompressed" ||
    ONE_QUALITY.includes(format) ||
    (quality === "fast" && NO_FAST.includes(format));
  if (!ignored) return undefined;
  return (
    `${WARNING_PREFIX}quality "${quality}" does nothing for ${format}: the file is the same ` +
    'as at "normal".'
  );
}

/** The warning every bc6hsf output carries, or undefined for other formats. */
export function signedHdrWarning(format: string): string | undefined {
  if (format !== "bc6hsf") return undefined;
  return (
    `${WARNING_PREFIX}the bc6hsf encoder is much less accurate than bc6h (about 5% against ` +
    "0.2% typical error in our test). Use bc6h unless the texture needs negative values."
  );
}

/** The warning for a source with transparency written to a format without alpha. */
export function lostAlphaWarning(format: string, range: "sdr" | "hdr" | "uncompressed"): string {
  const keep = range === "hdr" ? "rgba16float" : "bc7 or bc3";
  return (
    `${WARNING_PREFIX}the source has pixels that are not opaque, and the ${format} output has ` +
    `no alpha. Use ${keep} to keep it.`
  );
}

/** The warning for a source too large to scan for transparency (alpha.ts). */
export function uncheckedAlphaWarning(limit: number): string {
  return (
    `${WARNING_PREFIX}the source was not checked for transparency, because the job would ` +
    `decode more than ${limit} pixels for it. Fully transparent pixels may have lost their ` +
    "colour, and lost alpha is not reported."
  );
}

/** The warning for a succeeded job that has no preview. */
export function noPreviewWarning(reason: "failed" | "no time"): string {
  const why =
    reason === "failed"
      ? "because making it failed"
      : "because the job had already run close to its time limit";
  return `${WARNING_PREFIX}no preview was made, ${why}. The results are not affected.`;
}
