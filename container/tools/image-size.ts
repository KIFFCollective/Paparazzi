// Command-line wrapper around readImageSize, run inside the sandbox with Node's
// built-in TypeScript support:
//   node /opt/paparazzi/tools/image-size.ts exr in.exr
// prints one line such as `2048x1024 layers=1`, the same "WxH" shape vipsheader and
// jxlinfo print, so the Worker parses all three the same way.

import { closeSync, openSync, readSync } from "node:fs";
import { SIZED_KINDS, type SizedKind, readImageSize } from "./image-size-headers.ts";

/** Headers we read are small; 1 MiB leaves room for long EXR attribute lists. */
const HEAD_BYTES = 1024 * 1024;

const [kind, input] = process.argv.slice(2);
if (!kind || !input || !SIZED_KINDS.includes(kind as SizedKind)) {
  console.error(`usage: image-size.ts <${SIZED_KINDS.join("|")}> <file>`);
  process.exit(2);
}

try {
  const head = readHead(input);
  const { width, height, layers } = readImageSize(kind as SizedKind, head);
  console.log(`${width}x${height} layers=${layers}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

/** Reads only the start of the file: inputs can be up to 1 GiB. */
function readHead(path: string): Uint8Array {
  const file = openSync(path, "r");
  try {
    const buffer = new Uint8Array(HEAD_BYTES);
    const read = readSync(file, buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(file);
  }
}
