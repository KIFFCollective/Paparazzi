// Decodes the BC7 block modes without partitions (4, 5 and 6), which is what an encoder
// picks for a block of one colour, so a golden check can read pixels back. No tool in the
// converter image decodes BC7. The layout is Microsoft's "BC7 Format Mode Reference".

/** The interpolation weights for 2, 3 and 4 bit indices, out of 64. */
const WEIGHTS: Record<number, number[]> = {
  2: [0, 21, 43, 64],
  3: [0, 9, 18, 27, 37, 46, 55, 64],
  4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64],
};

/** Widens an n bit value to 8 bits by repeating its top bits. */
const widen = (value: number, bits: number) =>
  ((value << (8 - bits)) | (value >> (2 * bits - 8))) & 255;

const mix = (from: number, to: number, weight: number) =>
  ((64 - weight) * from + weight * to + 32) >> 6;

/** The 16 RGBA texels of one block, row by row. */
export function decodeBc7Block(block: Uint8Array): number[][] {
  const bits = block.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
  let at = 0;
  const read = (count: number) => {
    const value = Number((bits >> BigInt(at)) & ((1n << BigInt(count)) - 1n));
    at += count;
    return value;
  };
  let mode = 0;
  while (mode < 8 && read(1) === 0) mode++;
  if (mode < 4 || mode > 6) throw new Error(`BC7 mode ${mode} is not decoded here.`);

  const rotation = mode === 6 ? 0 : read(2);
  const swapIndices = mode === 4 ? read(1) : 0;
  const colorBits = mode === 4 ? 5 : 7;
  const alphaBits = mode === 4 ? 6 : mode === 5 ? 8 : 7;
  // Two endpoints per channel: red, green, blue, then alpha.
  const ends = [0, 1, 2, 3].map((c) => {
    const size = c < 3 ? colorBits : alphaBits;
    return [read(size), read(size)];
  });
  if (mode === 6) {
    const low = [read(1), read(1)];
    for (const channel of ends) channel.forEach((v, e) => (channel[e] = (v << 1) | low[e]));
  } else {
    for (const [c, channel] of ends.entries()) {
      const size = c < 3 ? colorBits : alphaBits;
      if (size < 8) channel.forEach((v, e) => (channel[e] = widen(v, size)));
    }
  }

  // The first texel's index is stored one bit short: its top bit is always 0.
  const indices = (width: number) =>
    Array.from({ length: 16 }, (_, i) => WEIGHTS[width][read(i === 0 ? width - 1 : width)]);
  const first = indices(mode === 6 ? 4 : 2);
  const second = mode === 6 ? first : indices(mode === 4 ? 3 : 2);
  const [color, alpha] = swapIndices ? [second, first] : [first, second];

  return Array.from({ length: 16 }, (_, i) => {
    const texel = ends.map(([from, to], c) => mix(from, to, (c < 3 ? color : alpha)[i]));
    if (rotation > 0) {
      [texel[rotation - 1], texel[3]] = [texel[3], texel[rotation - 1]];
    }
    return texel;
  });
}
