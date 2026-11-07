import { describe, expect, it } from "vite-plus/test";
import { type OutputSpec, type SourceInfo, resolveOutput } from "../server/services/options.ts";
import {
  type PlanJob,
  IMAGE_SIZE_SCRIPT,
  SPLIT_CUBEMAP_SCRIPT,
  frameProbeStep,
  inputFileName,
  measureStep,
  outputFileName,
  parseFrameCount,
  parseImageSize,
  planSteps,
} from "../server/services/routing.ts";
import type { InputKind } from "../server/services/sniff.ts";

// One block per row of the routing table in docs/SPEC.md 3.3.

function source(kind: InputKind, mayBeAnimated = false): SourceInfo {
  const dynamicRange = kind === "exr" || kind === "radiance" ? "hdr" : "sdr";
  return { kind, dynamicRange, mayBeAnimated };
}

function job(kind: InputKind, spec: OutputSpec, mayBeAnimated = false): PlanJob {
  const src = source(kind, mayBeAnimated);
  return { source: src, output: resolveOutput(spec, src, "outputs.0").output };
}

describe("SDR still to BC, ETC, EAC or ASTC LDR: ctt", () => {
  it("encodes PNG to BC7 in DDS with mipmaps", () => {
    expect(planSteps(job("png", { format: "bc7" }))).toEqual([
      {
        tool: "ctt",
        args: ["in.png", "-o", "out.dds", "-f", "bc7", "--quality", "basic", "--mipmap"],
      },
    ]);
  });

  it("passes ctt every option it understands", () => {
    const steps = planSteps(
      job("jpeg", {
        format: "astc_6x6",
        quality: "high",
        mipFilter: "lanczos3",
        colorSpace: "linear",
        alpha: "premultiplied",
        supercompression: "zstd",
      }),
    );
    expect(steps).toEqual([
      {
        tool: "ctt",
        args: [
          "in.jpg",
          "-o",
          "out.ktx2",
          "-f",
          "astc_6x6",
          "--quality",
          "slow",
          "--mipmap",
          "--mipmap-filter",
          "lanczos3",
          "--input-color-space",
          "linear",
          "--output-alpha",
          "premultiplied",
          "--zstd",
        ],
      },
    ]);
  });

  it("reads normal maps as linear", () => {
    const [step] = planSteps(job("png", { usage: "normal" }));
    expect(step.args).toEqual(
      expect.arrayContaining(["-f", "bc5", "--input-color-space", "linear"]),
    );
  });

  it("leaves out mipmaps when asked", () => {
    const [step] = planSteps(job("png", { mipmaps: false }));
    expect(step.args).not.toContain("--mipmap");
  });

  it("slices cross and strip cubemaps in ctt", () => {
    const [cross] = planSteps(job("png", { cubemap: "cross" }));
    expect(cross.args).toEqual(expect.arrayContaining(["--cubemap", "--cubemap-layout", "cross"]));
    const [strip] = planSteps(job("png", { cubemap: "strip" }));
    expect(strip.args).toEqual(expect.arrayContaining(["--cubemap-layout", "strip"]));
  });

  it("flips with libvips before encoding", () => {
    expect(planSteps(job("png", { flipY: true }))).toEqual([
      { tool: "vips", args: ["flip", "in.png", "flipped_0.png", "vertical"] },
      {
        tool: "ctt",
        args: ["flipped_0.png", "-o", "out.dds", "-f", "bc7", "--quality", "basic", "--mipmap"],
      },
    ]);
  });
});

describe("Animated GIF or WebP: libvips frames, then ctt", () => {
  it("probes the frame count first", () => {
    expect(frameProbeStep(job("gif", {}, true))).toEqual({
      tool: "vipsheader",
      args: ["-f", "n-pages", "in.gif"],
    });
    expect(frameProbeStep(job("webp", {}, false))).toBeUndefined();
  });

  it("builds a texture array with one layer per frame", () => {
    const steps = planSteps(job("webp", { format: "bc7" }, true), { frameCount: 3 });
    expect(steps).toEqual([
      { tool: "vips", args: ["copy", "in.webp[page=0]", "frame_0.png"] },
      { tool: "vips", args: ["copy", "in.webp[page=1]", "frame_1.png"] },
      { tool: "vips", args: ["copy", "in.webp[page=2]", "frame_2.png"] },
      {
        tool: "ctt",
        args: [
          "frame_0.png",
          "frame_1.png",
          "frame_2.png",
          "-o",
          "out.dds",
          "-f",
          "bc7",
          "--quality",
          "basic",
          "--mipmap",
        ],
      },
    ]);
  });

  it("keeps only the first frame with frames: first", () => {
    const steps = planSteps(job("gif", { frames: "first" }, true), { frameCount: 5 });
    expect(steps.map((step) => step.tool)).toEqual(["vips", "ctt"]);
    expect(steps[1].args[0]).toBe("frame_0.png");
  });

  it("sends a single-frame GIF straight to ctt", () => {
    const steps = planSteps(job("gif", {}, true), { frameCount: 1 });
    expect(steps).toHaveLength(1);
    expect(steps[0].args[0]).toBe("in.gif");
  });

  it("refuses to plan without the frame count", () => {
    expect(() => planSteps(job("gif", {}, true))).toThrow(/frame count/);
  });
});

describe("AVIF and JPEG XL: decoded to PNG first", () => {
  it("decodes AVIF with libvips", () => {
    const steps = planSteps(job("avif", {}));
    expect(steps[0]).toEqual({ tool: "vips", args: ["copy", "in.avif", "decoded.png"] });
    expect(steps[1].args[0]).toBe("decoded.png");
  });

  it("decodes JPEG XL with djxl", () => {
    const steps = planSteps(job("jxl", {}));
    expect(steps[0]).toEqual({ tool: "djxl", args: ["in.jxl", "decoded.png"] });
  });
});

describe("EXR or Radiance HDR to BC6H: ctt", () => {
  it("encodes BC6H with ctt", () => {
    expect(planSteps(job("exr", { usage: "hdr" }))).toEqual([
      {
        tool: "ctt",
        args: ["in.exr", "-o", "out.dds", "-f", "bc6h", "--quality", "basic", "--mipmap"],
      },
    ]);
    expect(planSteps(job("radiance", { format: "bc6hsf" }))[0].args[0]).toBe("in.hdr");
  });

  it("projects a panorama into a BC6H cubemap", () => {
    const [step] = planSteps(job("exr", { format: "bc6h", cubemap: "panorama" }));
    expect(step.args).toEqual(
      expect.arrayContaining(["--cubemap", "--cubemap-layout", "equirectangular"]),
    );
  });
});

describe("EXR or Radiance HDR to ASTC HDR or UASTC HDR: basisu", () => {
  it.each([
    ["astc_hdr_4x4", ["-hdr", "-uastc_level", "1"]],
    ["astc_hdr_6x6", ["-hdr_6x6", "-hdr_6x6_level", "2"]],
    ["uastc_hdr_6x6", ["-hdr_6x6i", "-hdr_6x6i_level", "2"]],
  ])("encodes %s", (format, mode) => {
    const steps = planSteps(job("exr", { format }));
    const noZstd = format === "uastc_hdr_6x6" ? [] : ["-ktx2_no_zstandard"];
    expect(steps).toEqual([
      {
        tool: "basisu",
        args: [...mode, "-mipmap", ...noZstd, "in.exr", "-output_file", "out.ktx2"],
      },
    ]);
  });

  it("keeps basisu's zstd when asked and maps the mip filter", () => {
    const [step] = planSteps(
      job("exr", { format: "astc_hdr_4x4", supercompression: "zstd", mipFilter: "catmull-rom" }),
    );
    expect(step.args).not.toContain("-ktx2_no_zstandard");
    expect(step.args).toEqual(expect.arrayContaining(["-mip_filter", "catmullrom"]));
  });

  it("maps quality to basisu levels", () => {
    const [fast] = planSteps(job("exr", { format: "astc_hdr_6x6", quality: "fast" }));
    const [high] = planSteps(job("exr", { format: "astc_hdr_6x6", quality: "high" }));
    expect(fast.args.slice(0, 3)).toEqual(["-hdr_6x6", "-hdr_6x6_level", "0"]);
    expect(high.args.slice(0, 3)).toEqual(["-hdr_6x6", "-hdr_6x6_level", "5"]);
  });
});

describe("HDR cross, strip or panorama to ASTC HDR: ctt, splitter, basisu", () => {
  it("projects into a float cubemap, splits it into faces, then encodes the faces", () => {
    const faces = [
      "face_0.dds",
      "face_1.dds",
      "face_2.dds",
      "face_3.dds",
      "face_4.dds",
      "face_5.dds",
    ];
    expect(planSteps(job("exr", { format: "astc_hdr_6x6", cubemap: "strip" }))).toEqual([
      {
        tool: "ctt",
        args: [
          "in.exr",
          "-o",
          "cube.dds",
          "-f",
          "rgba16float",
          "--cubemap",
          "--cubemap-layout",
          "strip",
        ],
      },
      { tool: "node", args: [SPLIT_CUBEMAP_SCRIPT, "cube.dds", "face"] },
      {
        tool: "basisu",
        args: [
          "-hdr_6x6",
          "-hdr_6x6_level",
          "2",
          "-cubemap",
          "-mipmap",
          "-ktx2_no_zstandard",
          ...faces,
          "-output_file",
          "out.ktx2",
        ],
      },
    ]);
  });
});

describe("Existing DDS or KTX2: ctt", () => {
  it("re-encodes an uncompressed texture", () => {
    const src: SourceInfo = { kind: "ktx2", dynamicRange: "hdr", mayBeAnimated: false };
    const plan = {
      source: src,
      output: resolveOutput({ format: "bc6h" }, src, "outputs.0").output,
    };
    expect(planSteps(plan)[0].args.slice(0, 5)).toEqual(["in.ktx2", "-o", "out.dds", "-f", "bc6h"]);
  });
});

describe("every plan", () => {
  it("uses argument arrays with no shell syntax", () => {
    const plans = [
      job("png", { flipY: true, cubemap: "cross" }),
      job("gif", { format: "etc2_rgba" }, true),
      job("exr", { format: "astc_hdr_6x6", cubemap: "panorama" }),
      job("jxl", { format: "eac_rg" }),
    ];
    for (const plan of plans) {
      for (const step of planSteps(plan, { frameCount: 2 })) {
        expect(["sh", "bash"]).not.toContain(step.tool);
        for (const arg of step.args) expect(arg).not.toMatch(/[;&|`$<>]/);
      }
    }
  });

  it("names files by kind and container", () => {
    expect(inputFileName("radiance")).toBe("in.hdr");
    expect(inputFileName("jpeg")).toBe("in.jpg");
    expect(outputFileName(job("png", { format: "astc_4x4" }).output)).toBe("out.ktx2");
  });
});

describe("parseFrameCount", () => {
  it("reads a count and enforces the 256-frame cap", () => {
    expect(parseFrameCount("4\n")).toBe(4);
    expect(parseFrameCount("256")).toBe(256);
    expect(() => parseFrameCount("257")).toThrow(/limit is 256/);
    expect(() => parseFrameCount("0")).toThrow(/frame count/);
    expect(() => parseFrameCount("n/a")).toThrow(/frame count/);
  });
});

describe("measureStep", () => {
  it("uses vipsheader for the formats libvips trusts", () => {
    for (const kind of ["png", "jpeg", "tiff", "gif", "webp", "avif"] as const) {
      expect(measureStep(kind)).toEqual({ tool: "vipsheader", args: [inputFileName(kind)] });
    }
  });

  it("uses jxlinfo for JPEG XL and our reader for the rest", () => {
    expect(measureStep("jxl")).toEqual({ tool: "jxlinfo", args: ["in.jxl"] });
    expect(measureStep("exr")).toEqual({
      tool: "node",
      args: [IMAGE_SIZE_SCRIPT, "exr", "in.exr"],
    });
    expect(measureStep("dds").args).toEqual([IMAGE_SIZE_SCRIPT, "dds", "in.dds"]);
  });
});

describe("parseImageSize", () => {
  it("reads the output of each measuring tool", () => {
    // Real output lines from vipsheader, jxlinfo and image-size.ts (2026-11-07).
    expect(parseImageSize("in.png: 2048x2048 uchar, 3 bands, srgb, pngload\n")).toEqual({
      width: 2048,
      height: 2048,
      layers: 1,
    });
    expect(parseImageSize("JPEG XL image, 2048x1024, lossy, 8-bit RGB\nColor space: RGB")).toEqual({
      width: 2048,
      height: 1024,
      layers: 1,
    });
    expect(parseImageSize("512x512 layers=6\n")).toEqual({ width: 512, height: 512, layers: 6 });
  });

  it("fails on output without a size", () => {
    expect(() => parseImageSize("vipsheader: not a known file format")).toThrow(/image size/);
  });
});
