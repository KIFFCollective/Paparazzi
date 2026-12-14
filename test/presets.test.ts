import { describe, expect, it } from "vite-plus/test";
import {
  LZMA_MS_PER_MEBIBYTE,
  checkJobSize,
  encodedSize,
  estimateEncodeMs,
} from "../server/services/plan/cost.ts";
import { FORMATS, bytesPerPixel } from "../server/services/plan/formats.ts";
import { type OutputSpec, outputSpecSchema } from "../server/services/plan/schema.ts";
import { type SourceInfo, resolveOutput } from "../server/services/plan/options.ts";
import { PRESETS } from "../server/services/plan/preset-table.ts";
import { applyPreset, listPresets } from "../server/services/plan/presets.ts";
import {
  measureOutputStep,
  outputFileName,
  planSteps,
  textureFileName,
} from "../server/services/plan/routing.ts";
import type { InputKind } from "../server/services/uploads/sniff.ts";

// The .lzma wrapper and the presets (M5).

function source(kind: InputKind): SourceInfo {
  const dynamicRange = kind === "exr" || kind === "radiance" ? "hdr" : "sdr";
  return { kind, dynamicRange, mayBeAnimated: false };
}

function resolve(spec: OutputSpec, kind: InputKind = "png") {
  return resolveOutput(spec, source(kind), "outputs.0");
}

describe("compression lzma", () => {
  it("adds xz as the last step and keeps the texture", () => {
    const { output, notes } = resolve({ format: "bc7", compression: "lzma" });
    const steps = planSteps({ source: source("png"), output });
    expect(steps.at(-1)).toEqual({
      tool: "xz",
      args: ["--format=lzma", "-6", "--keep", "--force", "out.dds"],
    });
    expect(steps.at(-2)?.tool).toBe("ctt");
    expect(textureFileName(output)).toBe("out.dds");
    expect(outputFileName(output)).toBe("out.dds.lzma");
    expect(measureOutputStep(output).args).toContain("out.dds");
    expect(notes.join(" ")).toContain("standard .lzma");
    expect(notes.join(" ")).not.toContain("Resonite");
  });

  it("wraps a basisu KTX2 file too", () => {
    const { output } = resolve({ format: "astc_hdr_4x4", compression: "lzma" }, "exr");
    const steps = planSteps({ source: source("exr"), output });
    expect(steps.map((step) => step.tool)).toEqual(["basisu", "xz"]);
  });

  it("is absent when not asked for", () => {
    const { output } = resolve({ compression: "none" });
    expect(output.compression).toBeUndefined();
    expect(outputFileName(output)).toBe("out.dds");
  });

  it("is costed from the size of the written texture", () => {
    const size = { width: 4096, height: 4096, layers: 1 };
    const plain = { tool: "ctt", format: "bc7", quality: "normal", mipmaps: false } as const;
    const extra =
      estimateEncodeMs({ ...plain, compression: "lzma" }, size) - estimateEncodeMs(plain, size);
    expect(extra).toBe(16 * LZMA_MS_PER_MEBIBYTE);
  });

  it("refuses a job whose compression cannot finish in time", () => {
    const { output } = resolve({ format: "rgba32float", compression: "lzma" });
    const cost = checkJobSize(output, { width: 8192, height: 8192 }, 1);
    expect(cost).toMatchObject({ ok: false });
    expect(cost.ok ? "" : cost.message).toContain("with LZMA compression");
  });

  it("is costed for all six faces of a panorama cubemap", () => {
    const { output } = resolve({ format: "bc7", cubemap: "panorama", compression: "lzma" });
    const { compression: _lzma, ...plain } = output;
    const measured = { width: 4096, height: 2048 };
    const extra =
      estimateEncodeMs(output, encodedSize(measured, output, 1)) -
      estimateEncodeMs(plain, encodedSize(measured, plain, 1));
    // Six 1024x1024 BC7 faces with mipmaps: 6 MiB and a third.
    expect(extra).toBe(8 * LZMA_MS_PER_MEBIBYTE);
  });

  it("knows the bytes per pixel of every format", () => {
    for (const format of FORMATS) expect(bytesPerPixel(format.id)).toBeGreaterThan(0);
    expect(bytesPerPixel("bc1")).toBe(0.5);
    expect(bytesPerPixel("astc_hdr_4x4")).toBe(1);
    expect(bytesPerPixel("astc_8x8")).toBe(0.25);
    expect(bytesPerPixel("rgba16float")).toBe(8);
  });
});

describe("presets", () => {
  it("unity: DDS, mipmaps, and BC7 flipped", () => {
    expect(resolve({ preset: "unity" }).output).toMatchObject({
      preset: "unity",
      format: "bc7",
      container: "dds",
      mipmaps: true,
      flipY: true,
    });
  });

  it("unity: other formats are not flipped", () => {
    expect(resolve({ preset: "unity", usage: "normal" }).output).toMatchObject({
      format: "bc5",
      flipY: false,
    });
  });

  it("unity: says so when a source cannot be flipped", () => {
    const { output, notes } = resolve({ preset: "unity" }, "bmp");
    expect(output.flipY).toBe(false);
    expect(notes.join(" ")).toContain("upside down");
  });

  it("godot: DDS with mipmaps and nothing resized or flipped", () => {
    const { output } = resolve({ preset: "godot", usage: "mask" });
    expect(output).toMatchObject({ format: "bc4", container: "dds", mipmaps: true, flipY: false });
    expect(output.maxSize).toBeUndefined();
  });

  it("web-ktx2: KTX2, zstd and a size limit", () => {
    expect(resolve({ preset: "web-ktx2" }).output).toMatchObject({
      format: "bc7",
      container: "ktx2",
      supercompression: "zstd",
      maxSize: 2048,
    });
  });

  it("follows an HDR source to BC6H when no usage is named", () => {
    for (const preset of ["unity", "godot", "web-ktx2"] as const) {
      for (const kind of ["exr", "radiance"] as const) {
        expect(resolve({ preset }, kind).output).toMatchObject({
          usage: "hdr",
          format: "bc6h",
          flipY: false,
        });
      }
    }
    // A named usage is the caller's choice, and keeps its error.
    expect(() => resolve({ preset: "unity", usage: "color" }, "exr")).toThrow("SDR format");
  });

  it("lets every explicit option override the preset", () => {
    const { output } = resolve({
      preset: "web-ktx2",
      format: "astc_6x6",
      mipmaps: false,
      supercompression: "none",
      maxSize: 512,
    });
    expect(output).toMatchObject({
      format: "astc_6x6",
      mipmaps: false,
      supercompression: "none",
      maxSize: 512,
    });
    expect(resolve({ preset: "unity", flipY: false }).output.flipY).toBe(false);
    expect(resolve({ preset: "web-ktx2", container: "dds" }).output).toMatchObject({
      container: "dds",
      supercompression: "none",
    });
  });

  it("uses the caller's width and height instead of its own size limit", () => {
    const { output } = resolve({ preset: "web-ktx2", width: 4096, height: 4096 });
    expect(output.maxSize).toBeUndefined();
    expect(output.width).toBe(4096);
  });

  it("never turns a valid request into an error", () => {
    expect(resolve({ preset: "web-ktx2", usage: "hdr" }, "exr").output.maxSize).toBeUndefined();
    expect(resolve({ preset: "web-ktx2" }, "dds").output.maxSize).toBeUndefined();
    expect(resolve({ preset: "unity", format: "astc_4x4" }).output.container).toBe("ktx2");
    expect(
      resolve({ preset: "web-ktx2", format: "uastc_hdr_6x6" }, "exr").output.supercompression,
    ).toBe("none");
    const cross = resolve({ preset: "web-ktx2", cubemap: "cross" }).output;
    expect(cross.maxSize).toBeUndefined();
  });

  it("still reports an unknown format", () => {
    expect(() => resolve({ preset: "unity", format: "nope" })).toThrow("Unknown format");
  });

  it("keeps resonite-like out of the request schema and the list", () => {
    expect(outputSpecSchema.safeParse({ preset: "resonite-like" }).success).toBe(false);
    expect(listPresets().presets.map((preset) => preset.id)).toEqual([
      "unity",
      "godot",
      "web-ktx2",
    ]);
    expect(PRESETS["resonite-like"].exposed).toBe(false);
  });

  it("has a working resonite-like definition", () => {
    const { spec } = applyPreset({ usage: "normal" }, "resonite-like", source("png"));
    expect(spec).toMatchObject({ normalLayout: "bc3nm", container: "dds", mipmaps: true });
    expect(resolve(spec).output).toMatchObject({ format: "bc3", swizzle: "0ggr" });
    expect(applyPreset({}, "resonite-like", source("png")).spec.format).toBe("bc3");
  });
});
