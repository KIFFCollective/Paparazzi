import { describe, expect, it } from "vite-plus/test";
import { ddsPreviewLevel } from "../container/tools/dds-level.ts";
import { type OutputSpec } from "../server/services/plan/schema.ts";
import { type SourceInfo, resolveOutputs } from "../server/services/plan/options.ts";
import { previewAttempts, previewsTexture } from "../server/services/plan/preview-plan.ts";
import type { InputKind } from "../server/services/uploads/sniff.ts";

// Previews (docs/SPEC.md 7.3): which outputs can be shown as the encoded texture, the
// commands for both kinds, and the one mip level taken out of a DDS.

function job(spec: OutputSpec, kind: InputKind = "png") {
  const dynamicRange = kind === "exr" || kind === "radiance" ? "hdr" : "sdr";
  const source: SourceInfo = { kind, dynamicRange, mayBeAnimated: false };
  return { source, output: resolveOutputs([spec], source).outputs[0] };
}

const small = { width: 512, height: 512 };
const attempts = (spec: OutputSpec, kind: InputKind = "png") =>
  previewAttempts(job(spec, kind), { size: small }, small).map((attempt) => attempt.of);

describe("what a preview shows", () => {
  it("is the texture where basisu can decode it, with the source as a fallback", () => {
    for (const format of ["bc1", "bc2", "bc3", "bc4", "bc5", "bc7", "rgba8unorm"]) {
      expect(attempts({ format }), format).toEqual(["texture", "source"]);
    }
    expect(attempts({ format: "astc_6x6" })).toEqual(["texture", "source"]);
    expect(attempts({ format: "bc7", compression: "lzma" })).toEqual(["texture", "source"]);
  });

  it("is the source for every other output", () => {
    for (const spec of [
      { format: "bc7", container: "ktx2" },
      { format: "etc2_rgba" },
      { format: "bc4s" },
      { format: "rgba16float" },
      { format: "astc_6x6", supercompression: "zlib" },
    ] as OutputSpec[]) {
      expect(attempts(spec), JSON.stringify(spec)).toEqual(["source"]);
    }
    for (const format of ["bc6h", "astc_hdr_4x4", "astc_hdr_6x6", "uastc_hdr_6x6"]) {
      expect(attempts({ format }, "exr"), format).toEqual(["source"]);
    }
  });

  it("is the source for a large DDS without mipmaps, which has no small level", () => {
    const output = job({ format: "bc7", mipmaps: false }).output;
    expect(previewsTexture(output, { width: 4096, height: 4096 })).toBe(false);
    expect(previewsTexture(output, small)).toBe(true);
  });

  it("is the source for a KTX2 too large to decode", () => {
    const output = job({ format: "astc_6x6" }).output;
    expect(previewsTexture(output, { width: 2049, height: 16 })).toBe(false);
    expect(previewsTexture(output)).toBe(false);
  });

  it("reads the file the encoder was given", () => {
    const [source] = previewAttempts(job({ format: "etc2_rgb", flipY: true }), { size: small });
    expect(source.steps).toEqual([
      { tool: "vips", args: expect.arrayContaining(["thumbnail", "flipped_0.png"]) },
    ]);
  });

  it("has ctt prepare what libvips cannot read, in sRGB for HDR", () => {
    const [source] = previewAttempts(job({ format: "bc6h" }, "exr"));
    expect(source.steps[0]).toEqual({
      tool: "ctt",
      args: expect.arrayContaining(["in.exr", "--output-color-space", "srgb"]),
    });
  });
});

/** A DX10 DDS header: BC1 unless told otherwise. */
function header(width: number, height: number, mips: number, format = 71) {
  const file = new Uint8Array(148);
  const view = new DataView(file.buffer);
  const set = (offset: number, value: number) => view.setUint32(offset, value, true);
  set(0, 0x20534444);
  set(12, height);
  set(16, width);
  set(28, mips);
  set(84, 0x30315844);
  set(128, format);
  set(140, 1);
  return file;
}

const fields = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer);
  return [16, 12, 28].map((offset) => view.getUint32(offset, true));
};

describe("the mip level a preview decodes", () => {
  it("is the smallest one still at least 256 wide", () => {
    const level = ddsPreviewLevel(header(1024, 512, 11));
    expect(fields(level.header)).toEqual([256, 128, 1]);
    // Past the 1024x512 and 512x256 levels, at 8 bytes per 4x4 block.
    expect(level.offset).toBe(148 + (256 * 128 + 128 * 64) * 8);
    expect(level.length).toBe(64 * 32 * 8);
  });

  it("is the whole image when it is small or has no mipmaps", () => {
    expect(ddsPreviewLevel(header(100, 60, 1, 28))).toMatchObject({
      offset: 148,
      length: 100 * 60 * 4,
    });
    expect(ddsPreviewLevel(header(2048, 2048, 1)).offset).toBe(148);
  });

  it("refuses a large image without mipmaps and formats basisu cannot read", () => {
    expect(() => ddsPreviewLevel(header(4096, 4096, 1))).toThrow("No level small enough");
    expect(() => ddsPreviewLevel(header(64, 64, 1, 95))).toThrow("Unsupported DXGI format");
  });
});
