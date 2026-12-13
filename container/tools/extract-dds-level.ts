// Command-line wrapper around ddsPreviewLevel, run inside the sandbox with Node's
// built-in TypeScript support:
//   node /opt/paparazzi/tools/extract-dds-level.ts texture.dds level.dds
// Only the header and the chosen level are read: a texture can be gigabytes.

import { closeSync, openSync, readSync, writeFileSync } from "node:fs";
import { DDS_DATA_START, ddsPreviewLevel } from "./dds-level.ts";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: extract-dds-level.ts <texture.dds> <level.dds>");
  process.exit(2);
}

try {
  const file = openSync(input, "r");
  try {
    const { offset, length, header } = ddsPreviewLevel(readAt(file, 0, DDS_DATA_START));
    writeFileSync(output, Buffer.concat([header, readAt(file, offset, length)]));
  } finally {
    closeSync(file);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

function readAt(file: number, position: number, length: number): Uint8Array {
  const buffer = new Uint8Array(length);
  if (readSync(file, buffer, 0, length, position) !== length) {
    throw new Error("The DDS file is truncated.");
  }
  return buffer;
}
