// Answers the quality questions of docs/SPEC.md 11 by experiment, with the converter
// image. Results and their meaning: docs/research/quality-probes.md. Rerun after a tool
// upgrade. Manual script, never run in CI:
//   docker build -t paparazzi-converter:dev container/
//   node scripts/quality-probes.ts
// The HDR quality table also needs test/fixtures/sky_1k.exr (scripts/fetch-fixtures.ts)
// and is skipped without it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Converter, withConverter } from "./golden-container.ts";
import { type Pixel, exr, noise, png } from "./golden-images.ts";
import { readTexture } from "./golden-texture.ts";

const WORK = resolve("test/fixtures/work/probes");

/** Writes the input images into a new case folder. */
function folderWith(converter: Converter, name: string, files: Record<string, Buffer>): string {
  const folder = converter.prepare(name, {});
  for (const [file, bytes] of Object.entries(files)) writeFileSync(resolve(folder, file), bytes);
  return folder;
}

/** The texture data of one output file (all levels, in file order). */
const dataOf = (folder: string, file: string) =>
  readTexture(readFileSync(resolve(folder, file))).levels;

/** Any EXR basisu wrote, as rows of RGBA floats; ctt does the decoding. */
function readExr(converter: Converter, name: string, folder: string, file: string): Float32Array {
  converter.exec(name, "ctt", [file, "-o", "read.dds", "-f", "rgba32float"]);
  const [data] = dataOf(folder, "read.dds");
  return new Float32Array(Uint8Array.from(data).buffer);
}

// --- Cubemap face orientation ----------------------------------------------------

const FACES = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"];
const SIDE = 8;

/** The ways a square can be turned or mirrored: output (x, y) to source (x, y). */
const TRANSFORMS: Record<string, (x: number, y: number) => [number, number]> = {
  upright: (x, y) => [x, y],
  "rotated 90": (x, y) => [y, SIDE - 1 - x],
  "rotated 180": (x, y) => [SIDE - 1 - x, SIDE - 1 - y],
  "rotated 270": (x, y) => [SIDE - 1 - y, x],
  "mirrored left-right": (x, y) => [SIDE - 1 - x, y],
  "mirrored top-bottom": (x, y) => [x, SIDE - 1 - y],
};

/** Every pixel says which cell it came from (red) and where in the cell (green, blue). */
const cells =
  (columns: number): Pixel =>
  (x, y) => [
    (Math.floor(y / SIDE) * columns + Math.floor(x / SIDE)) * 20,
    (x % SIDE) * 30,
    (y % SIDE) * 30,
  ];

function orientation(converter: Converter): void {
  console.log("\n## Cross and strip slicing: which cell becomes which face");
  const layouts = [
    ["cross", 4, 3],
    ["cross", 3, 4],
    ["strip", 6, 1],
  ] as const;
  for (const [layout, columns, rows] of layouts) {
    const name = `${layout}-${columns}x${rows}`;
    const input = png(columns * SIDE, rows * SIDE, cells(columns));
    const folder = folderWith(converter, name, { "in.png": input });
    const args = ["in.png", "-o", "out.dds", "-f", "rgba8unorm", "--cubemap"];
    converter.exec(name, "ctt", [...args, "--cubemap-layout", layout]);
    const [data] = dataOf(folder, "out.dds");
    const faces = FACES.map((face, i) => {
      const at = (x: number, y: number) => (i * SIDE * SIDE + y * SIDE + x) * 4;
      const cell = data[at(0, 0)] / 20;
      const turn = Object.entries(TRANSFORMS).find(([, from]) =>
        Array.from({ length: SIDE * SIDE }, (_, p) => [p % SIDE, Math.floor(p / SIDE)]).every(
          ([x, y]) => {
            const [sx, sy] = from(x, y);
            return data[at(x, y) + 1] === sx * 30 && data[at(x, y) + 2] === sy * 30;
          },
        ),
      );
      return `${face}=(${cell % columns},${Math.floor(cell / columns)}) ${turn?.[0] ?? "?"}`;
    });
    console.log(`${name}: ${faces.join("; ")}`);
  }
}

/** A different colour per longitude quarter, with the top and bottom rows apart. */
const compass: Pixel = (x, y) => {
  if (y < 8) return [0, 0, 8];
  if (y >= 24) return [0, 8, 0];
  const quarter = Math.floor((((x + 8) % 64) / 64) * 4); // centred on 0, 90, 180, 270 deg
  return [quarter + 1, (x % 16) / 16, (y % 16) / 16];
};

function panorama(converter: Converter): void {
  console.log("\n## Panorama projection and the basisu cubemap lane");
  const folder = folderWith(converter, "panorama", { "in.exr": exr(64, 32, compass) });
  const cube = ["in.exr", "-o", "cube.dds", "-f", "rgba16float", "--cubemap"];
  converter.exec("panorama", "ctt", [...cube, "--cubemap-layout", "equirectangular"]);
  converter.exec("panorama", "node", [
    "/opt/paparazzi/tools/split-cubemap-dds.ts",
    "cube.dds",
    "face",
  ]);
  const faceFiles = FACES.map((_, i) => `face_${i}.dds`);
  converter.exec("panorama", "basisu", [
    "-hdr",
    "-cubemap",
    ...faceFiles,
    "-output_file",
    "out.ktx2",
  ]);
  converter.exec("panorama", "basisu", ["-unpack", "-no_ktx", "out.ktx2"]);

  // The float faces ctt made, and the same faces after basisu.
  const wanted = faceFiles.map((file) => {
    converter.exec("panorama", "ctt", [file, "-o", "read.dds", "-f", "rgba32float"]);
    return new Float32Array(Uint8Array.from(dataOf(folder, "read.dds")[0]).buffer);
  });
  const side = Math.sqrt(wanted[0].length / 4);
  wanted.forEach((face, i) => {
    const middle = (side / 2) * side * 4 + (side / 2) * 4;
    const unpacked = `out_hdr_unpacked_rgb_ASTC_HDR_4X4_RGBA_face_${i}_layer_0000.exr`;
    const got = readExr(converter, "panorama", folder, unpacked);
    const errors = wanted.map((other) => meanError(other, got));
    const closest = errors.indexOf(Math.min(...errors));
    console.log(
      `${FACES[i]}: centre red=${face[middle].toFixed(2)} blue=${face[middle + 2].toFixed(2)} ` +
        `green=${face[middle + 1].toFixed(2)}; basisu face ${i} matches ctt face ${closest} ` +
        `(mean error ${errors[closest].toFixed(3)})`,
    );
  });
}

function meanError(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) sum += Math.abs(a[i + c] - b[i + c]);
  }
  return sum / ((a.length / 4) * 3);
}

// --- Mipmap filtering ------------------------------------------------------------

function mipFiltering(converter: Converter): void {
  console.log("\n## HDR mip filtering (64x64 input, values along one row of level 1)");
  // A one-pixel checker of 0 and 8: averaging light values gives 4 everywhere.
  const checker: Pixel = (x, y) => Array(3).fill((x + y) % 2 === 0 ? 8 : 0);
  // A two-pixel column at the left edge and a four-pixel one inside, on a dim ground. A
  // wide filter spreads them into their neighbours; wrapping reaches the right edge.
  const columns: Pixel = (x) => Array(3).fill(x < 2 ? 32 : x >= 16 && x < 20 ? 64 : 1);
  const shown = [0, 1, 7, 8, 9, 10, 31];
  const row = (data: Float32Array) =>
    shown.map((x) => `x${x}=${data[(16 * 32 + x) * 4].toFixed(2)}`).join(" ");

  for (const [label, pixel] of [
    ["checker", checker],
    ["columns", columns],
  ] as const) {
    const input = exr(64, 64, pixel);
    const basisu = (name: string, flags: string[]) => {
      const folder = folderWith(converter, name, { "in.exr": input });
      const args = ["-hdr", "-mipmap", ...flags, "in.exr", "-output_file", "out.ktx2"];
      converter.exec(name, "basisu", args);
      return folder;
    };
    const name = `mip-${label}`;
    const folder = basisu(name, []);
    converter.exec(name, "basisu", ["-unpack", "-no_ktx", "out.ktx2"]);
    const unpacked = "out_hdr_unpacked_rgb_ASTC_HDR_4X4_RGBA_level_1_face_0_layer_0000.exr";
    console.log(`basisu, ${label}: ${row(readExr(converter, name, folder, unpacked))}`);

    const wanted = dataOf(folder, "out.ktx2");
    const options = [["-mip_clamp"], ["-mip_filter", "box"], ["-mip_filter", "lanczos3"]];
    for (const [i, flags] of options.entries()) {
      const other = dataOf(basisu(`${name}-${i}`, flags), "out.ktx2");
      const same = wanted.every((level, n) => level.equals(other[n]));
      console.log(`  ${flags.join(" ")}: ${same ? "no change at all" : "changes the output"}`);
    }

    const cttFolder = folderWith(converter, `${name}-ctt`, { "in.exr": input });
    const args = ["in.exr", "-o", "out.ktx2", "-f", "rgba32float", "--mipmap"];
    converter.exec(`${name}-ctt`, "ctt", args);
    const level1 = new Float32Array(Uint8Array.from(dataOf(cttFolder, "out.ktx2")[1]).buffer);
    console.log(`ctt (default triangle), ${label}: ${row(level1)}`);
  }
}

// --- Edge padding ----------------------------------------------------------------

/** Where a padded pixel takes its value from, per padding rule; -1 means zero. */
const PADDINGS: Record<string, (i: number, size: number) => number> = {
  "repeat the edge pixel": (i, size) => Math.min(i, size - 1),
  mirror: (i, size) => (i < size ? i : 2 * size - 1 - i),
  "wrap around": (i, size) => i % size,
  "transparent black": (i, size) => (i < size ? i : -1),
};

function edgePadding(converter: Converter): void {
  console.log("\n## Edge padding in ctt's encoders (partial blocks)");
  const busy: Pixel = (x, y) => [noise(x, y, 1), x * 30, y * 30, 128 + noise(x, y, 2) / 2];
  const bright: Pixel = (x, y) => [noise(x, y, 1) / 32, x / 2, y / 2];
  const formats = "bc1 bc2 bc3 bc4 bc4s bc5 bc5s bc7 etc1 etc2_rgb etc2_rgba eac_r eac_rg";
  for (const format of [...formats.split(" "), "astc_4x4", "astc_6x6", "bc6h", "bc6hsf"]) {
    // An image that leaves a partial block, and the next full multiple of the block.
    const block = format === "astc_6x6" ? 6 : 4;
    const [size, full] = [block + 2, block * 2];
    const hdr = format.startsWith("bc6");
    const write = (width: number, pixel: Pixel) =>
      hdr ? exr(width, width, pixel) : png(width, width, pixel);
    const source = hdr ? bright : busy;
    const input = hdr ? "exr" : "png";

    const encode = (label: string, width: number, pixel: Pixel) => {
      const name = `pad-${format}-${label.split(" ")[0]}`;
      const folder = folderWith(converter, name, { [`in.${input}`]: write(width, pixel) });
      converter.exec(name, "ctt", [`in.${input}`, "-o", "out.ktx2", "-f", format]);
      return dataOf(folder, "out.ktx2")[0];
    };
    const partial = encode("partial", size, source);
    const same = Object.entries(PADDINGS).filter(([label, from]) => {
      const padded: Pixel = (x, y) => {
        const [sx, sy] = [from(x, size), from(y, size)];
        return sx < 0 || sy < 0 ? [0, 0, 0, 0] : source(sx, sy);
      };
      return encode(label, full, padded).equals(partial);
    });
    console.log(`${format}: ${same.map(([label]) => label).join(", ") || "none of the four"}`);
  }
}

// --- HDR quality per level -------------------------------------------------------

function hdrQuality(converter: Converter): void {
  const sky = resolve("test/fixtures/sky_1k.exr");
  if (!existsSync(sky)) {
    console.log("\n## HDR quality: skipped, test/fixtures/sky_1k.exr is missing");
    return;
  }
  console.log("\n## HDR quality per preset on sky_1k.exr (basisu -compare_hdr, level 0)");
  const modes = [
    ["astc_hdr_4x4", "-hdr", "-uastc_level", ["0", "1", "3"]],
    ["astc_hdr_6x6", "-hdr_6x6", "-hdr_6x6_level", ["0", "2", "5"]],
  ] as const;
  for (const [format, mode, flag, levels] of modes) {
    levels.forEach((level, i) => {
      const name = `quality-${format}-${level}`;
      converter.prepare(name, { "in.exr": sky });
      converter.exec(name, "basisu", [mode, flag, level, "in.exr", "-output_file", "out.ktx2"]);
      converter.exec(name, "basisu", ["-unpack", "-no_ktx", "out.ktx2"]);
      const block = format.endsWith("4x4") ? "4X4" : "6X6";
      const unpacked = `out_hdr_unpacked_rgb_ASTC_HDR_${block}_RGBA_face_0_layer_0000.exr`;
      const report = converter.exec(name, "basisu", [
        "-compare_hdr",
        "-file",
        "in.exr",
        "-file",
        unpacked,
      ]);
      const metrics = report.split("\n").filter((line) => /PSNR/i.test(line));
      console.log(`${format} ${["fast", "normal", "high"][i]}: ${metrics.join(" | ")}`);
    });
  }
}

withConverter(WORK, [], (converter) => {
  orientation(converter);
  panorama(converter);
  mipFiltering(converter);
  edgePadding(converter);
  hdrQuality(converter);
});
