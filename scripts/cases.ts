// The smoke cases: at least one real conversion per routing lane (docs/SPEC.md 3.3).
// Shared by scripts/smoke-image.ts (plain Docker) and scripts/smoke-convert.ts (the
// HTTP API). Fixtures come from scripts/fetch-fixtures.ts.

import type { OutputSpec } from "../server/services/options.ts";

export type SmokeCase = { name: string; fixture: string; output: OutputSpec };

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
  // Existing textures re-encoded by ctt.
  { name: "dds-rgba8-to-bc1-dds", fixture: "brick_512_rgba8.dds", output: { format: "bc1" } },
  { name: "ktx2-rgba16f-to-bc6h", fixture: "sky_1k_rgba16f.ktx2", output: { format: "bc6h" } },
];
