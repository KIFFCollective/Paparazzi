// The transparent golden input, and the checks of what conversion does to it. A hash only
// says that output changed; these say what the pixels must be.

import { decodeBc7Block } from "./golden-bc7.ts";
import type { Pixel } from "./golden-images.ts";
import { readTexture } from "./golden-texture.ts";

export const TRANSPARENT_SIZE = 32;

/** Opaque red, then a strip of half transparent red, then fully transparent green. */
export const transparent: Pixel = (x) =>
  x < 8 ? [200, 0, 0, 255] : x < 12 ? [200, 0, 0, 128] : [0, 200, 0, 0];

type Check = (file: Buffer) => void;

function expectTexel(got: number[], wanted: number[], where: string, tolerance = 0): void {
  if (wanted.every((value, i) => Math.abs(got[i] - value) <= tolerance)) return;
  throw new Error(`${where}: ${got.join()} instead of ${wanted.join()}`);
}

/** Every texel of every level of an rgba8 DDS, with its place. */
function* texels(dds: Buffer) {
  const data = readTexture(dds).levels[0];
  let offset = 0;
  for (let size = TRANSPARENT_SIZE; size >= 1; size >>= 1) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++, offset += 4) {
        const got = [...data.subarray(offset, offset + 4)];
        yield { size, x, y, got, where: `${size}x${size} texel ${x},${y}` };
      }
    }
  }
}

/** Straight alpha: the colour under alpha 0 is kept, and does not bleed into the rest. */
const straightRgba8: Check = (dds) => {
  for (const { size, x, y, got, where } of texels(dds)) {
    if (size === TRANSPARENT_SIZE) {
      expectTexel(got, transparent(x, y), where);
    } else if (got[3] > 0) {
      // Any opaque weight at all: the transparent green must not show.
      expectTexel(got, [200, 0, 0, got[3]], where);
    } else if (size >= 8 && x > size / 2) {
      // Only transparent pixels under the filter: their colour, unweighted.
      expectTexel(got, [0, 200, 0, 0], where);
    }
  }
};

/**
 * "opaque" multiplies the colour by alpha in linear light, as ctt did before the scan:
 * half transparent red 200 becomes 147, and the colour under alpha 0 becomes black.
 */
const opaqueRgba8: Check = (dds) => {
  for (const { size, x, y, got, where } of texels(dds)) {
    if (size !== TRANSPARENT_SIZE) continue;
    const [red, , , alpha] = transparent(x, y);
    const wanted = alpha === 255 ? red : alpha === 0 ? 0 : 147;
    expectTexel(got, [wanted, 0, 0, alpha], where);
  }
};

/** The base level of a BC7 DDS, within what the encoder's rounding allows. */
const straightBc7: Check = (dds) => {
  const data = readTexture(dds).levels[0];
  const blocksWide = TRANSPARENT_SIZE / 4;
  for (let block = 0; block < blocksWide * blocksWide; block++) {
    const decoded = decodeBc7Block(data.subarray(block * 16, block * 16 + 16));
    for (const [i, got] of decoded.entries()) {
      const x = (block % blocksWide) * 4 + (i % 4);
      const y = Math.floor(block / blocksWide) * 4 + Math.floor(i / 4);
      expectTexel(got, transparent(x, y), `BC7 texel ${x},${y}`, 2);
    }
  }
};

/** The golden cases that are also checked pixel by pixel, by name. */
export const PIXEL_CHECKS: Readonly<Record<string, Check>> = {
  "transparent-rgba8": straightRgba8,
  "transparent-opaque": opaqueRgba8,
  "transparent-bc7": straightBc7,
};
