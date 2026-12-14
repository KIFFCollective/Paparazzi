// Command-line wrapper around alpha-pixels.ts, run inside the sandbox with Node's
// built-in TypeScript support:
//   node /opt/paparazzi/tools/scan-alpha.ts alpha_0.dds in.png
// rewrites the rgba32float DDS in place (alpha 0 becomes a tiny alpha) and prints
// "zero=N nonopaque=N premultiplied=0|1". The second file is the one it was decoded from.
//   node /opt/paparazzi/tools/scan-alpha.ts --color-space space.dds
// prints "srgb" or "linear" for an rgba8unorm DDS.

import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import {
  DDS_PIXEL_OFFSET,
  PIXEL_BYTES,
  isPremultiplied,
  isSrgbDds,
  nudgeZeroAlpha,
} from "./alpha-pixels.ts";

/** The pixels are handled in pieces, so a large texture does not sit in memory twice. */
const CHUNK_BYTES = PIXEL_BYTES * 65536;
/** Enough of a source to hold the header fields isPremultiplied reads. */
const HEADER_BYTES = 4096;

const [first, second] = process.argv.slice(2);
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

function scan(path: string, source: string): string {
  const file = openSync(path, "r+");
  const size = fstatSync(file).size;
  const chunk = Buffer.alloc(CHUNK_BYTES);
  let zero = 0;
  let nonOpaque = 0;
  for (let offset = DDS_PIXEL_OFFSET; offset < size; offset += CHUNK_BYTES) {
    const pixels = chunk.subarray(0, readSync(file, chunk, 0, CHUNK_BYTES, offset));
    const counts = nudgeZeroAlpha(pixels);
    if (counts.zero > 0) writeSync(file, pixels, 0, pixels.length, offset);
    zero += counts.zero;
    nonOpaque += counts.nonOpaque;
  }
  closeSync(file);
  const premultiplied = isPremultiplied(readHeader(source)) ? 1 : 0;
  return `zero=${zero} nonopaque=${nonOpaque} premultiplied=${premultiplied}`;
}

if (first === "--color-space") {
  console.log(isSrgbDds(readHeader(second)) ? "srgb" : "linear");
} else {
  console.log(scan(first, second));
}
