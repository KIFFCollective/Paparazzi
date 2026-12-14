// Writes the golden corpus inputs into test/golden/inputs/. The files are committed, so
// this runs only to add an input. Do not regenerate existing ones during a tool upgrade:
// a codec input made by the new tool would differ, and the comparison would mean nothing.
// Existing files are therefore never overwritten.
//
//   docker build -t paparazzi-converter:dev container/
//   node scripts/golden-inputs.ts
//
// All content is made by this script (no third-party images).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Pixel, bmp, exr, noise, png, radiance } from "./golden-images.ts";
import { TRANSPARENT_SIZE, transparent } from "./golden-transparent.ts";

const INPUTS = resolve("test/golden/inputs");
const IMAGE = "paparazzi-converter:dev";

/** Gradients, a hard-edged checker, noise and a varying alpha: all hard in some way. */
const color: Pixel = (x, y) => {
  const checker = ((x >> 3) + (y >> 3)) % 2 === 0;
  if (x < 32 && y < 32) return [x * 8, y * 8, 128, 255];
  if (y < 32) return checker ? [230, 40, 30, 255] : [20, 60, 220, 96];
  if (x < 32) return [noise(x, y, 1), noise(x, y, 2), noise(x, y, 3), 255];
  return [90 + x, 200 - y, 60, (x - 32) * 8];
};

/** A bumpy tangent-space normal map. */
const normal: Pixel = (x, y) => {
  const nx = Math.sin(x / 5) * 0.5;
  const ny = Math.cos(y / 7) * 0.5;
  const nz = Math.sqrt(1 - nx * nx - ny * ny);
  return [nx, ny, nz].map((v) => Math.round((v * 0.5 + 0.5) * 255));
};

/** Linear HDR values from near black to bright, with one very bright spot. */
const hdr: Pixel = (x, y) => {
  if (Math.hypot(x - 40, y - 10) < 4) return [900, 800, 600];
  return [x / 16, (y / 16) ** 2, 0.02 + noise(x, y, 4) / 64];
};

const SIDE = 16;
/** Six faces with different colours, each with a gradient so rotation is visible. */
const faceColor = (face: number, x: number, y: number) => [40 * face, x * 16, y * 16];
const cross: Pixel = (x, y) => {
  const cell = `${Math.floor(x / SIDE)},${Math.floor(y / SIDE)}`;
  const face = ["2,1", "0,1", "1,0", "1,2", "1,1", "3,1"].indexOf(cell);
  return face < 0 ? [0, 0, 0] : faceColor(face, x % SIDE, y % SIDE);
};
const strip: Pixel = (x, y) => faceColor(Math.floor(x / SIDE), x % SIDE, y);

const written: Record<string, Buffer> = {
  "transparent.png": png(TRANSPARENT_SIZE, TRANSPARENT_SIZE, transparent),
  "color.png": png(64, 64, color),
  "odd.png": png(30, 22, color),
  "normal.png": png(64, 64, normal),
  "cross.png": png(SIDE * 4, SIDE * 3, cross),
  "strip.png": png(SIDE * 6, SIDE, strip),
  "color.bmp": bmp(64, 64, color),
  "hdr.exr": exr(64, 64, hdr),
  "panorama.exr": exr(64, 32, hdr),
  "hdr.hdr": radiance(64, 64, hdr),
};

/** Runs one command in a container with the inputs folder mounted. */
function inImage(image: string, command: string[]): void {
  execFileSync(
    "docker",
    ["run", "--rm", "-v", `${INPUTS}:/inputs`, "-w", "/inputs", image, ...command],
    { stdio: "inherit" },
  );
}

/** Inputs only a codec can write, made once from color.png. */
const encoded: Record<string, string[]> = {
  "color.jpg": ["vips", "copy", "color.png", "color.jpg"],
  "color.tif": ["vips", "copy", "color.png", "color.tif"],
  "color.gif": ["vips", "copy", "color.png", "color.gif"],
  "color.webp": ["vips", "webpsave", "color.png", "color.webp", "--lossless"],
  "color.jxl": ["cjxl", "color.png", "color.jxl", "-d", "0"],
  // Four frames: color.png is cut into 64x16 pages.
  "anim.webp": ["vips", "webpsave", "color.png", "anim.webp", "--page-height", "16"],
  "rgba8.dds": ["ctt", "color.png", "-o", "rgba8.dds", "-f", "rgba8unorm"],
  "rgba16f.ktx2": ["ctt", "hdr.exr", "-o", "rgba16f.ktx2", "-f", "rgba16float"],
};

mkdirSync(INPUTS, { recursive: true });
for (const [name, bytes] of Object.entries(written)) {
  if (existsSync(resolve(INPUTS, name))) continue;
  writeFileSync(resolve(INPUTS, name), bytes);
  console.log(`wrote ${name}`);
}
for (const [name, command] of Object.entries(encoded)) {
  if (existsSync(resolve(INPUTS, name))) continue;
  inImage(IMAGE, command);
  console.log(`wrote ${name}`);
}

// The converter image reads AVIF but has no AV1 encoder, so a throwaway image with
// libheif's encoder plugin writes this one file. Nothing is added to the project.
if (!existsSync(resolve(INPUTS, "color.avif"))) {
  const tag = "paparazzi-golden-avif:tmp";
  const dockerfile = [
    `FROM ${IMAGE}`,
    "RUN apt-get update && apt-get install -y --no-install-recommends libheif-plugin-aomenc",
  ].join("\n");
  execFileSync("docker", ["build", "-t", tag, "-"], { input: dockerfile });
  try {
    inImage(tag, ["vips", "heifsave", "color.png", "color.avif", "--compression", "av1"]);
    console.log("wrote color.avif");
  } finally {
    execFileSync("docker", ["image", "rm", tag]);
  }
}
