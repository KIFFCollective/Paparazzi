// The smoke cases: at least one real conversion per routing lane (docs/SPEC.md 3.3).
// Shared by scripts/smoke-image.ts (plain Docker) and scripts/smoke-convert.ts (the
// HTTP API). Fixtures come from scripts/fetch-fixtures.ts.

import type { OutputSpec } from "../server/services/plan/schema.ts";

export type SmokeCase = {
  name: string;
  fixture: string;
  output: OutputSpec;
  /** Further outputs of the same job. */
  moreOutputs?: OutputSpec[];
  /** Size the written texture must have, checked by both smoke scripts when present. */
  expectSize?: { width: number; height: number };
  /**
   * A pixel of the resized image (the file `resized_0.png`) that must have a grey value
   * in a range, checked by scripts/smoke-image.ts only. With the left-to-right ramp
   * fixture, the left edge is near 0 for a stretch and near a quarter of the way up the
   * ramp for a centre crop, so it tells fill from cover.
   */
  expectPixel?: { x: number; y: number; min: number; max: number };
  /**
   * For an uncompressed rgba8unorm output made with a swizzle: the texel at 64,64 of the
   * written DDS must equal the source's texel at 64,64 with the swizzle applied (within a
   * rounding of 2). Checked by scripts/smoke-image.ts only, which can read the source and
   * the output; a compressed texture cannot be read back here.
   */
  expectSwizzledTexel?: boolean;
};

export const CASES: SmokeCase[] = [
  // SDR stills straight into ctt.
  { name: "png-bc7-dds", fixture: "brick_2k.png", output: { format: "bc7" } },
  { name: "png4k-bc7-dds", fixture: "brick_4k.png", output: { format: "bc7" } },
  { name: "png-astc6x6-ktx2", fixture: "brick_2k.png", output: { format: "astc_6x6" } },
  { name: "png-etc2rgba-ktx2", fixture: "brick_512.png", output: { format: "etc2_rgba" } },
  { name: "normal-bc5-dds", fixture: "brick_normal_2k.png", output: { usage: "normal" } },
  { name: "jpeg-bc1-dds", fixture: "brick_512.jpg", output: { format: "bc1" } },
  { name: "tiff-bc7-dds", fixture: "brick_512.tif", output: { format: "bc7" } },
  { name: "bmp-bc7-dds", fixture: "gradient_256.bmp", output: { format: "bc7" } },
  { name: "gif-static-bc7-dds", fixture: "brick_512.gif", output: { format: "bc7" } },
  { name: "webp-static-bc7-dds", fixture: "brick_512.webp", output: { format: "bc7" } },
  {
    name: "png-bc7-flipy-zstd-ktx2",
    fixture: "brick_512.png",
    output: {
      format: "bc7",
      container: "ktx2",
      supercompression: "zstd",
      flipY: true,
      mipFilter: "lanczos3",
    },
  },
  { name: "png-rgba8-dds", fixture: "brick_512.png", output: { format: "rgba8unorm" } },
  // Decoded first: animated frames through libvips, AVIF through libvips, JXL through djxl.
  { name: "webp-anim-bc7-array-dds", fixture: "anim.webp", output: { format: "bc7" } },
  {
    name: "webp-anim-first-bc7-dds",
    fixture: "anim.webp",
    output: { format: "bc7", frames: "first" },
  },
  { name: "avif-bc7-dds", fixture: "fox.avif", output: { format: "bc7" } },
  { name: "jxl-bc7-dds", fixture: "brick_2k.jxl", output: { format: "bc7" } },
  // Previews (M6): every case makes one; these add decoding paths the others miss.
  { name: "png-bc3-dds", fixture: "brick_512.png", output: { format: "bc3" } },
  {
    name: "png-astc4x4-zstd-ktx2",
    fixture: "brick_512.png",
    output: { format: "astc_4x4", supercompression: "zstd" },
  },
  {
    name: "png-astc6x6-zlib-ktx2",
    fixture: "brick_512.png",
    output: { format: "astc_6x6", supercompression: "zlib" },
  },
  {
    name: "png4k-bc7-nomips-dds",
    fixture: "brick_4k.png",
    output: { format: "bc7", mipmaps: false },
  },
  // HDR sources.
  { name: "exr-bc6h-dds", fixture: "sky_2k.exr", output: { usage: "hdr" } },
  { name: "exr-astchdr4x4-ktx2", fixture: "sky_2k.exr", output: { format: "astc_hdr_4x4" } },
  { name: "exr-astchdr6x6-ktx2", fixture: "sky_2k.exr", output: { format: "astc_hdr_6x6" } },
  { name: "exr-uastchdr6x6-ktx2", fixture: "sky_1k.exr", output: { format: "uastc_hdr_6x6" } },
  { name: "radiance-bc6h-dds", fixture: "brick_512.hdr", output: { format: "bc6h" } },
  {
    name: "panorama-bc6h-cubemap-dds",
    fixture: "sky_2k.exr",
    output: { format: "bc6h", cubemap: "panorama" },
  },
  {
    name: "panorama-astchdr6x6-cubemap-ktx2",
    fixture: "sky_1k.exr",
    output: { format: "astc_hdr_6x6", cubemap: "panorama" },
  },
  // The prepare step (M4): resize and power of two, by libvips before ctt.
  {
    name: "png-maxsize-bc7-dds",
    fixture: "brick_2k.png",
    output: { format: "bc7", maxSize: 512 },
    expectSize: { width: 512, height: 512 },
  },
  {
    name: "jpeg-maxsize-bc1-dds",
    fixture: "brick_512.jpg",
    output: { format: "bc1", maxSize: 256 },
    expectSize: { width: 256, height: 256 },
  },
  {
    name: "normal-maxsize-bc5-dds",
    fixture: "brick_normal_2k.png",
    output: { usage: "normal", maxSize: 512 },
    expectSize: { width: 512, height: 512 },
  },
  {
    name: "png-box-contain-bc7-dds",
    fixture: "ramp_512x256.png",
    output: { format: "bc7", width: 300, height: 200, fit: "contain" },
    expectSize: { width: 300, height: 150 },
  },
  {
    name: "png-box-cover-bc7-dds",
    fixture: "ramp_512x256.png",
    output: { format: "bc7", width: 300, height: 200, fit: "cover" },
    expectSize: { width: 300, height: 200 },
    expectPixel: { x: 0, y: 100, min: 24, max: 45 },
  },
  {
    name: "png-box-fill-bc7-dds",
    fixture: "ramp_512x256.png",
    output: { format: "bc7", width: 300, height: 200, fit: "fill" },
    expectSize: { width: 300, height: 200 },
    expectPixel: { x: 0, y: 100, min: 0, max: 12 },
  },
  {
    name: "png-box-enlarge-rgba8-dds",
    fixture: "brick_512.png",
    output: { format: "rgba8unorm", width: 1024, height: 1024 },
    expectSize: { width: 1024, height: 1024 },
  },
  {
    name: "png-pot-up-stretch-bc7-dds",
    fixture: "brick_512.png",
    output: {
      format: "bc7",
      width: 300,
      height: 200,
      fit: "fill",
      powerOfTwo: "up",
      powerOfTwoMethod: "stretch",
    },
    expectSize: { width: 512, height: 256 },
  },
  {
    name: "png-pot-down-pad-bc7-dds",
    fixture: "brick_512.png",
    output: {
      format: "bc7",
      width: 300,
      height: 200,
      fit: "fill",
      powerOfTwo: "down",
      powerOfTwoMethod: "pad",
    },
    expectSize: { width: 256, height: 128 },
  },
  {
    name: "png-pot-nearest-bc7-dds",
    fixture: "brick_512.png",
    output: { format: "bc7", width: 300, height: 200, fit: "fill", powerOfTwo: "nearest" },
    expectSize: { width: 256, height: 256 },
  },
  {
    name: "png-maxsize-flipy-bc7-dds",
    fixture: "brick_2k.png",
    output: { format: "bc7", maxSize: 256, flipY: true },
    expectSize: { width: 256, height: 256 },
  },
  // Decoded first, then resized: AVIF and an animation (every frame the same size).
  { name: "avif-maxsize-bc7-dds", fixture: "fox.avif", output: { format: "bc7", maxSize: 64 } },
  {
    name: "webp-anim-maxsize-bc7-array-dds",
    fixture: "anim.webp",
    output: { format: "bc7", maxSize: 32 },
  },
  // Channel options (M4 slice 2). The rgba8unorm cases are read back and compared with the
  // source texel; the BC cases check that the real encode runs.
  {
    name: "png-swizzle-bgra-rgba8-dds",
    fixture: "brick_512.png",
    output: { format: "rgba8unorm", swizzle: "bgra" },
    expectSwizzledTexel: true,
  },
  {
    name: "normal-swizzle-0ggr-rgba8-dds",
    fixture: "brick_normal_2k.png",
    output: { format: "rgba8unorm", usage: "normal", swizzle: "0ggr", maxSize: 256 },
    expectSize: { width: 256, height: 256 },
    expectSwizzledTexel: true,
  },
  {
    name: "png-swizzle-0r0g-rgba8-dds",
    fixture: "brick_normal_2k.png",
    output: { format: "rgba8unorm", usage: "normal", swizzle: "0r0g", maxSize: 256 },
    expectSwizzledTexel: true,
  },
  {
    name: "png-swizzle-rgb1-bc7-dds",
    fixture: "brick_512.png",
    output: { format: "bc7", swizzle: "rgb1" },
  },
  {
    name: "normal-bc3nm-dds",
    fixture: "brick_normal_2k.png",
    output: { usage: "normal", normalLayout: "bc3nm" },
    expectSize: { width: 2048, height: 2048 },
  },
  {
    name: "normal-bc3nm-maxsize-ktx2",
    fixture: "brick_normal_2k.png",
    output: { usage: "normal", normalLayout: "bc3nm", container: "ktx2", maxSize: 512 },
    expectSize: { width: 512, height: 512 },
  },
  {
    name: "normal-layout-rg-bc5-dds",
    fixture: "brick_normal_2k.png",
    output: { usage: "normal", normalLayout: "rg" },
  },
  {
    name: "panorama-facesize-bc6h-cubemap-dds",
    fixture: "sky_2k.exr",
    output: { format: "bc6h", cubemap: "panorama", cubemapFaceSize: 128 },
    expectSize: { width: 128, height: 128 },
  },
  {
    name: "panorama-facesize-astchdr6x6-cubemap-ktx2",
    fixture: "sky_1k.exr",
    output: { format: "astc_hdr_6x6", cubemap: "panorama", cubemapFaceSize: 64 },
    expectSize: { width: 64, height: 64 },
  },
  {
    name: "png-panorama-facesize-bc7-cubemap-dds",
    fixture: "brick_512.png",
    output: { format: "bc7", cubemap: "panorama", cubemapFaceSize: 64 },
    expectSize: { width: 64, height: 64 },
  },
  // Existing textures re-encoded by ctt.
  { name: "dds-rgba8-to-bc1-dds", fixture: "brick_512_rgba8.dds", output: { format: "bc1" } },
  { name: "ktx2-rgba16f-to-bc6h", fixture: "sky_1k_rgba16f.ktx2", output: { format: "bc6h" } },
  // LZMA (M5): the texture, then xz around it. scripts/smoke-image.ts decompresses the
  // result and compares it with the texture byte for byte.
  {
    name: "png-bc7-lzma-dds",
    fixture: "brick_2k.png",
    output: { format: "bc7", compression: "lzma" },
  },
  {
    name: "png-astc6x6-lzma-ktx2",
    fixture: "brick_512.png",
    output: { format: "astc_6x6", compression: "lzma" },
  },
  // Presets (M5).
  {
    name: "preset-unity-bc7-dds",
    fixture: "brick_2k.png",
    output: { preset: "unity" },
    expectSize: { width: 2048, height: 2048 },
  },
  {
    name: "preset-godot-normal-bc5-dds",
    fixture: "brick_normal_2k.png",
    output: { preset: "godot", usage: "normal" },
    expectSize: { width: 2048, height: 2048 },
  },
  {
    name: "preset-web-ktx2-bc7-zstd-ktx2",
    fixture: "brick_4k.png",
    output: { preset: "web-ktx2" },
    expectSize: { width: 2048, height: 2048 },
  },
  // Several outputs in one job (M5 slice 2). Two of them share the name out.dds.lzma in the
  // sandbox, so this also checks that a later output replaces the earlier file.
  {
    name: "three-outputs",
    fixture: "brick_512.png",
    output: { format: "bc7", compression: "lzma" },
    moreOutputs: [{ format: "bc1" }, { format: "bc7", compression: "lzma", maxSize: 256 }],
  },
  // Two basisu outputs, which both write out.ktx2 in the sandbox.
  {
    name: "two-basisu-outputs",
    fixture: "sky_1k.exr",
    output: { format: "astc_hdr_4x4" },
    moreOutputs: [{ format: "astc_hdr_6x6" }],
  },
];
