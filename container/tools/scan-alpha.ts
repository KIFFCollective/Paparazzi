// Command-line wrapper around alpha-pixels.ts, run inside the sandbox with Node's
// built-in TypeScript support:
//   node /opt/paparazzi/tools/scan-alpha.ts alpha_0.dds in.png
// rewrites the rgba32float DDS in place (alpha 0 becomes a tiny alpha) and prints
// "zero=N nonopaque=N premultiplied=0|1". The second file is the one it was decoded from.
// With --signed it also stores red and green as value * 2 - 1, for bc4s and bc5s, unless
// the file already holds negative values.
//   node /opt/paparazzi/tools/scan-alpha.ts --color-space space.dds
// prints "srgb" or "linear" for an rgba8unorm DDS.

import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import {
  DDS_PIXEL_OFFSET,
  PIXEL_BYTES,
  isPremultiplied,
  hasNegative,
  isSrgbDds,
  nudgeZeroAlpha,
  remapToSigned,
} from "./alpha-pixels.ts";

/** The pixels are handled in pieces, so a large texture does not sit in memory twice. */
const CHUNK_BYTES = PIXEL_BYTES * 65536;
/** Enough of a source to hold the header fields isPremultiplied reads. */
const HEADER_BYTES = 4096;

const [first, second, third] = process.argv.slice(2);
if (!first || !second) {
  console.error("usage: scan-alpha.ts <decoded.dds> <source> | --color-space <rgba8.dds>");
  process.exit(2);
}

function readHeader(path: string): Buffer {
  const file = openSync(path, "r");
  const header = Buffer.alloc(HEADER_BYTES);
  const length = readSync(file, header, 0, HEADER_BYTES, 0);
  closeSync(file);
  return header.subarray(0, length);
}

/** Calls `visit` with each piece of the pixels, writing it back when `visit` says so. */
function eachChunk(path: string, visit: (pixels: Buffer) => boolean): void {
  const file = openSync(path, "r+");
  const size = fstatSync(file).size;
  const chunk = Buffer.alloc(CHUNK_BYTES);
  for (let offset = DDS_PIXEL_OFFSET; offset < size; offset += CHUNK_BYTES) {
    const pixels = chunk.subarray(0, readSync(file, chunk, 0, CHUNK_BYTES, offset));
    if (visit(pixels)) writeSync(file, pixels, 0, pixels.length, offset);
  }
  closeSync(file);
}

function scan(path: string, source: string, signed: boolean): string {
  let remap = signed;
  if (remap) {
    eachChunk(path, (pixels) => {
      if (hasNegative(pixels)) remap = false;
      return false;
    });
  }
  let zero = 0;
  let nonOpaque = 0;
  eachChunk(path, (pixels) => {
    const counts = nudgeZeroAlpha(pixels);
    if (remap) remapToSigned(pixels);
    zero += counts.zero;
    nonOpaque += counts.nonOpaque;
    return remap || counts.zero > 0;
  });
  const premultiplied = isPremultiplied(readHeader(source)) ? 1 : 0;
  return `zero=${zero} nonopaque=${nonOpaque} premultiplied=${premultiplied}`;
}

if (first === "--color-space") {
  console.log(isSrgbDds(readHeader(second)) ? "srgb" : "linear");
} else {
  console.log(scan(first, second, third === "--signed"));
}
