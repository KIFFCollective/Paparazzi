// What the alpha scan does to pixels, and how it reads a source's alpha mode. Pure
// functions with no I/O, unit tested in test/alpha.test.ts. scan-alpha.ts runs them.

/**
 * Stands in for an alpha of 0. ctt filters with alpha weights and then divides by the
 * summed alpha, which turns the colour of a fully transparent pixel into black. With a
 * tiny alpha instead, an opaque neighbour still outweighs it completely, and an area with
 * no other alpha gets the plain average of its colours. Every 8 and 16 bit format, and
 * half float, rounds this back to 0; rgba32float keeps it.
 */
export const TINY_ALPHA = 1e-20;

/** Bytes before the pixels in the DX10 DDS files ctt writes. */
export const DDS_PIXEL_OFFSET = 148;

/** One rgba32float pixel. */
export const PIXEL_BYTES = 16;

export type AlphaCounts = { zero: number; nonOpaque: number };

/** Replaces each alpha of 0 in a run of rgba32float pixels, and counts what it saw. */
export function nudgeZeroAlpha(pixels: Uint8Array): AlphaCounts {
  const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  let zero = 0;
  let nonOpaque = 0;
  for (let offset = 12; offset < pixels.byteLength; offset += PIXEL_BYTES) {
    const alpha = view.getFloat32(offset, true);
    if (alpha < 1) nonOpaque++;
    if (alpha === 0) {
      zero++;
      view.setFloat32(offset, TINY_ALPHA, true);
    }
  }
  return { zero, nonOpaque };
}

/**
 * Whether any red or green value of a pixel that shows is below 0: the source already
 * holds signed data. What lies under alpha 0 does not say what the visible values mean.
 */
export function hasNegative(pixels: Uint8Array): boolean {
  const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let offset = 0; offset < pixels.byteLength; offset += PIXEL_BYTES) {
    const negative = view.getFloat32(offset, true) < 0 || view.getFloat32(offset + 4, true) < 0;
    if (negative && view.getFloat32(offset + 12, true) !== 0) return true;
  }
  return false;
}

/**
 * Stores red and green as value * 2 - 1, the way a signed format is read: 0 becomes -1
 * and the middle of a normal map becomes 0. The signed formats keep no other channel.
 */
export function remapToSigned(pixels: Uint8Array): void {
  const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let offset = 0; offset < pixels.byteLength; offset += PIXEL_BYTES) {
    for (const channel of [offset, offset + 4]) {
      view.setFloat32(channel, view.getFloat32(channel, true) * 2 - 1, true);
    }
  }
}

/**
 * Whether a DDS or KTX2 header says the colour is already multiplied by alpha. Such a
 * source has no colour to keep where alpha is 0, and must not be weighted by it again.
 */
export function isPremultiplied(header: Buffer): boolean {
  if (header.toString("latin1", 0, 4) === "DDS ") {
    const hasDx10 =
      header.length >= DDS_PIXEL_OFFSET && header.toString("latin1", 84, 88) === "DX10";
    return hasDx10 && (header.readUInt32LE(144) & 7) === 2; // DDS_ALPHA_MODE_PREMULTIPLIED
  }
  if (header.toString("latin1", 1, 7) !== "KTX 20") return false;
  // The data format descriptor's flags byte: bit 0 is "alpha premultiplied".
  const flags = header.readUInt32LE(48) + 15;
  return flags < header.length && (header[flags] & 1) === 1;
}

/** True when a DDS's DXGI format is one of the sRGB ones ctt writes for rgba8unorm. */
export function isSrgbDds(header: Buffer): boolean {
  return header.readUInt32LE(128) === 29; // DXGI_FORMAT_R8G8B8A8_UNORM_SRGB
}
