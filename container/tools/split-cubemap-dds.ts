// Command-line wrapper around splitCubemapDds, run inside the sandbox with Node's
// built-in TypeScript support:
//   node /opt/paparazzi/tools/split-cubemap-dds.ts faces.dds face
// writes face_0.dds ... face_5.dds (+X, -X, +Y, -Y, +Z, -Z) next to the input.

import { readFileSync, writeFileSync } from "node:fs";
import { splitCubemapDds } from "./cubemap-dds.ts";

const [input, prefix] = process.argv.slice(2);
if (!input || !prefix) {
  console.error("usage: split-cubemap-dds.ts <cubemap.dds> <output-prefix>");
  process.exit(2);
}

try {
  const { width, height, faces } = splitCubemapDds(readFileSync(input));
  faces.forEach((face, i) => writeFileSync(`${prefix}_${i}.dds`, face));
  console.log(`wrote 6 faces of ${width}x${height}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
