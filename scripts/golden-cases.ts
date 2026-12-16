// The golden corpus cases: every output format at least once, plus one case for each
// routing step or option that changes pixels. Inputs are the committed files in
// test/golden/inputs/. Names must be unique; they are the keys of the manifest.

import { FORMATS } from "../server/services/plan/formats.ts";
import { type OutputSpec, QUALITIES } from "../server/services/plan/schema.ts";

export type GoldenCase = { name: string; input: string; output: OutputSpec };

/**
 * DDS has no sRGB version of these two, so ctt fails on an sRGB source (docs/TODO.md).
 * They are read as linear here.
 */
const NEEDS_LINEAR = ["r8unorm", "rg8unorm"];

/** One case per format, from the 64x64 colour or HDR input. */
const everyFormat: GoldenCase[] = FORMATS.map((format) => ({
  name: `format-${format.id}`,
  input: format.range === "hdr" ? "hdr.exr" : "color.png",
  output: {
    format: format.id,
    ...(NEEDS_LINEAR.includes(format.id) && { colorSpace: "linear" as const }),
  },
}));

/** The quality presets we map to each encoder's own levels (SPEC 3.4). */
const everyQuality: GoldenCase[] = [
  ["bc7", "color.png"],
  ["astc_6x6", "color.png"],
  ["bc6h", "hdr.exr"],
  ["astc_hdr_4x4", "hdr.exr"],
  ["astc_hdr_6x6", "hdr.exr"],
  ["uastc_hdr_6x6", "hdr.exr"],
].flatMap(([format, input]) =>
  QUALITIES.filter((quality) => quality !== "normal").map((quality) => ({
    name: `quality-${format}-${quality}`,
    input,
    output: { format, quality },
  })),
);

/** Every input kind the sniffer accepts, through its decoder, to uncompressed pixels. */
const everyInput: GoldenCase[] = [
  "color.jpg",
  "color.tif",
  "color.bmp",
  "color.gif",
  "color.webp",
  "color.avif",
  "color.jxl",
  "rgba8.dds",
  "hdr.hdr",
  "rgba16f.ktx2",
].map((input) => ({
  name: `input-${input.replace(".", "-")}`,
  input,
  output: {
    format: input.startsWith("hdr") || input.startsWith("rgba16f") ? "rgba16float" : "rgba8unorm",
  },
}));

const options: GoldenCase[] = [
  // Transparency, also checked pixel by pixel (golden-transparent.ts).
  { name: "transparent-rgba8", input: "transparent.png", output: { format: "rgba8unorm" } },
  {
    name: "transparent-opaque",
    input: "transparent.png",
    output: { format: "rgba8unorm", alpha: "opaque" },
  },
  { name: "transparent-bc7", input: "transparent.png", output: { format: "bc7" } },
  // Resizing must keep the colour under alpha 0 too, by both ways of naming a size.
  {
    name: "transparent-maxsize",
    input: "transparent.png",
    output: { format: "rgba8unorm", maxSize: 16, mipmaps: false },
  },
  {
    name: "transparent-stretch",
    input: "transparent.png",
    output: { format: "rgba8unorm", width: 16, height: 16, fit: "fill", mipmaps: false },
  },
  // A resize of CMYK, whose fourth band is not alpha, and of an animation with alpha.
  { name: "resize-cmyk", input: "cmyk.tif", output: { format: "rgba8unorm", maxSize: 32 } },
  { name: "resize-animation", input: "anim.webp", output: { format: "rgba8unorm", maxSize: 32 } },
  // The other encoder that "high" picks for these formats.
  ...["bc1", "bc4", "bc5"].map((format) => ({
    name: `quality-${format}-high`,
    input: "color.png",
    output: { format, quality: "high" as const },
  })),
  // A float source is remapped like any other.
  { name: "signed-float-bc5s", input: "rgba16f.ktx2", output: { format: "bc5s" } },
  // Signed formats store a 0..1 source as -1..1.
  { name: "signed-bc4s", input: "transparent.png", output: { format: "bc4s", mipmaps: false } },
  // Usage presets.
  { name: "usage-normal", input: "normal.png", output: { usage: "normal" } },
  { name: "usage-mask", input: "color.png", output: { usage: "mask" } },
  // Mip filters, for both tools.
  ...(["catmull-rom", "gaussian", "lanczos3"] as const).flatMap((mipFilter) => [
    { name: `mip-ctt-${mipFilter}`, input: "color.png", output: { format: "bc7", mipFilter } },
    {
      name: `mip-basisu-${mipFilter}`,
      input: "hdr.exr",
      output: { format: "astc_hdr_4x4", mipFilter },
    },
  ]),
  { name: "no-mipmaps", input: "color.png", output: { format: "bc7", mipmaps: false } },
  // A size that is not a multiple of any block size.
  { name: "odd-bc7", input: "odd.png", output: { format: "bc7" } },
  { name: "odd-astc_6x6", input: "odd.png", output: { format: "astc_6x6" } },
  // How the source is read and how alpha is written.
  { name: "linear-source", input: "color.png", output: { format: "bc7", colorSpace: "linear" } },
  { name: "premultiplied", input: "color.png", output: { format: "bc7", alpha: "premultiplied" } },
  { name: "flip-y", input: "color.png", output: { format: "rgba8unorm", flipY: true } },
  // Supercompression.
  {
    name: "ktx2-zstd",
    input: "color.png",
    output: { format: "bc7", container: "ktx2", supercompression: "zstd" },
  },
  {
    name: "ktx2-zlib",
    input: "color.png",
    output: { format: "bc7", container: "ktx2", supercompression: "zlib" },
  },
  {
    name: "ktx2-basisu-zstd",
    input: "hdr.exr",
    output: { format: "astc_hdr_4x4", supercompression: "zstd" },
  },
  // Animation.
  { name: "animation-array", input: "anim.webp", output: { format: "rgba8unorm" } },
  { name: "animation-first", input: "anim.webp", output: { format: "bc7", frames: "first" } },
  // Cubemaps, uncompressed so that face order and orientation are in the hashes.
  { name: "cube-cross", input: "cross.png", output: { format: "rgba8unorm", cubemap: "cross" } },
  { name: "cube-strip", input: "strip.png", output: { format: "rgba8unorm", cubemap: "strip" } },
  {
    name: "cube-panorama",
    input: "panorama.exr",
    output: { format: "rgba16float", cubemap: "panorama" },
  },
  {
    name: "cube-panorama-bc6h",
    input: "panorama.exr",
    output: { format: "bc6h", cubemap: "panorama" },
  },
  // The cubemap lane through our face splitter and basisu.
  {
    name: "cube-panorama-astc_hdr_6x6",
    input: "panorama.exr",
    output: { format: "astc_hdr_6x6", cubemap: "panorama" },
  },
];

/**
 * Formats whose encoder does not always write the same bytes. ctt's default ETC1 encoder
 * (Intel ISPC, also used for etc2_rgb) reads stack memory it never set, so when it runs
 * on several threads a few level 0 blocks now and then come out differently (about one
 * run in ten on GitHub's runners). docs/ISSUES.md has the cause and the upstream draft.
 * scripts/golden.ts runs these cases more than once; see there.
 */
export const UNSTABLE_FORMATS = ["etc1", "etc2_rgb"];

export function isUnstable(golden: GoldenCase): boolean {
  return UNSTABLE_FORMATS.includes(golden.output.format ?? "");
}

export const GOLDEN_CASES: GoldenCase[] = [
  ...everyFormat,
  ...everyQuality,
  ...everyInput,
  ...options,
];
