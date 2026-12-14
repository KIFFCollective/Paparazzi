// The transparent golden input, and the check that its colours survive conversion. A
// hash only says that output changed; this says what the pixels must be.

import type { Pixel } from "./golden-images.ts";
import { readTexture } from "./golden-texture.ts";

export const TRANSPARENT_SIZE = 32;

/** Left quarter opaque red; the rest fully transparent but green. */
export const transparent: Pixel = (x) => (x < 8 ? [200, 0, 0, 255] : [0, 200, 0, 0]);

/** Throws unless the rgba8 DDS keeps the colour under alpha 0 without bleeding it. */
export function checkTransparentColor(dds: Buffer): void {
  const data = readTexture(dds).levels[0];
  const expect = (offset: number, wanted: number[], where: string) => {
    const got = [...data.subarray(offset, offset + 4)];
    if (got.join() !== wanted.join())
      throw new Error(`${where}: ${got.join()} instead of ${wanted.join()}`);
  };
  let offset = 0;
  for (let size = TRANSPARENT_SIZE; size >= 1; size >>= 1) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++, offset += 4) {
        const where = `${size}x${size} texel ${x},${y}`;
        if (size === TRANSPARENT_SIZE) {
          expect(offset, transparent(x, y), where);
        } else if (data[offset + 3] > 0) {
          // Any opaque weight at all: the transparent green must not show.
          expect(offset, [200, 0, 0, data[offset + 3]], where);
        } else if (size >= 8 && x > size / 2) {
          // Only transparent pixels under the filter: their colour, unweighted.
          expect(offset, [0, 200, 0, 0], where);
        }
      }
    }
  }
}
