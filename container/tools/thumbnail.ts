// `vips thumbnail` that keeps the colour of fully transparent pixels, run inside the
// sandbox with Node's built-in TypeScript support:
//   node /opt/paparazzi/tools/thumbnail.ts <input> <output.png> <thumbnail arguments>
//
// thumbnail weights the colour by alpha, so that transparent colour does not bleed into
// opaque edges, and that leaves pixels with no alpha black. Textures may keep data there.
// Where the result is fully transparent and black, the colour is taken from a second
// resize of the colour alone. Every pixel with any alpha keeps thumbnail's own value, and
// a result with no fully transparent pixel is thumbnail's own file.

import { execFileSync } from "node:child_process";
import { renameSync, rmSync } from "node:fs";

const [input, output, ...options] = process.argv.slice(2);
if (!input || !output || options.length === 0) {
  console.error("usage: thumbnail.ts <input> <output.png> <width> [thumbnail options]");
  process.exit(2);
}

function vips(...args: string[]): void {
  execFileSync("vips", args, { stdio: ["ignore", "ignore", "inherit"] });
}

function header(file: string, field: string): string {
  return execFileSync("vipsheader", ["-f", field, file], { encoding: "utf8" }).trim();
}

/** The band count, when the last band is alpha; else undefined. */
function alphaBands(file: string): number | undefined {
  const bands = Number(header(file, "bands"));
  if (bands === 2) return bands;
  // In a CMYK image the fourth band is black ink. vipsheader prints the enum's full name,
  // "((VipsInterpretation) VIPS_INTERPRETATION_CMYK)".
  return bands === 4 && !/cmyk/i.test(header(file, "interpretation")) ? bands : undefined;
}

const made: string[] = [];
function temporary(name: string): string {
  const file = `${output}.${name}.png`;
  made.push(file);
  return file;
}

/** The resize, then the colour of fully transparent black pixels put back. */
function resizeKeepingColor(bands: number): void {
  const colors = `${bands - 1}`;
  const resized = temporary("resized");
  const alpha = temporary("alpha");
  vips("thumbnail", input, resized, ...options);
  vips("extract_band", resized, alpha, colors);
  const lowest = execFileSync("vips", ["min", alpha], { encoding: "utf8" });
  if (Number(lowest) > 0) {
    renameSync(resized, output);
    return;
  }
  const weighted = temporary("weighted");
  const source = temporary("source");
  const unweighted = temporary("unweighted");
  const any = temporary("any");
  const black = temporary("black");
  const clear = temporary("clear");
  const hidden = temporary("hidden");
  const colour = temporary("colour");
  vips("extract_band", resized, weighted, "0", "--n", colors);
  vips("extract_band", input, source, "0", "--n", colors);
  vips("thumbnail", source, unweighted, ...options);
  // The one file at the source's full size; give its disk back at once.
  rmSync(source);
  vips("bandbool", weighted, any, "or");
  vips("relational_const", any, black, "equal", "0");
  vips("relational_const", alpha, clear, "equal", "0");
  vips("boolean", black, clear, hidden, "and");
  vips("ifthenelse", hidden, unweighted, weighted, colour);
  vips("bandjoin", `${colour} ${alpha}`, output);
}

const bands = alphaBands(input);
if (bands === undefined) {
  vips("thumbnail", input, output, ...options);
} else {
  try {
    resizeKeepingColor(bands);
  } finally {
    for (const file of made) rmSync(file, { force: true });
  }
}
