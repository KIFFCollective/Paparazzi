import { describe, expect, it } from "vite-plus/test";
import {
  PRESETS,
  SPLIT_CUBEMAP_SCRIPT,
  inputFileName,
  isPreset,
  outputFileName,
  parseFrameCount,
  planSteps,
  probeStep,
} from "../server/services/steps.ts";

describe("planSteps", () => {
  it("returns argument arrays with no shell syntax for every preset", () => {
    for (const preset of PRESETS) {
      const steps = planSteps(preset, "normal", { frameCount: 3 });
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        expect(step.tool).not.toBe("sh");
        for (const arg of step.args) {
          expect(arg).not.toMatch(/[;&|`$]/);
        }
      }
    }
  });

  it("encodes PNG to BC7 in DDS with mipmaps through ctt", () => {
    expect(planSteps("png-bc7-dds", "normal")).toEqual([
      {
        tool: "ctt",
        args: ["in.png", "-o", "out.dds", "-f", "bc7", "--quality", "basic", "--mipmap"],
      },
    ]);
  });

  it("maps quality to each tool's own levels", () => {
    expect(planSteps("png-bc7-dds", "high")[0]?.args).toContain("slow");
    expect(planSteps("exr-astchdr6x6-ktx2", "fast")[0]?.args).toEqual(
      expect.arrayContaining(["-hdr_6x6_level", "0"]),
    );
  });

  it("treats normal maps as linear", () => {
    expect(planSteps("normal-bc5-dds", "normal")[0]?.args).toEqual(
      expect.arrayContaining(["--input-color-space", "linear"]),
    );
  });

  it("sends ASTC HDR to basisu and BC6H to ctt", () => {
    expect(planSteps("exr-astchdr6x6-ktx2", "normal")[0]?.tool).toBe("basisu");
    expect(planSteps("exr-bc6h-dds", "normal")[0]?.tool).toBe("ctt");
  });

  it("projects a panorama with ctt, splits the faces, then basisu encodes the cubemap", () => {
    const steps = planSteps("equirect-astchdr6x6-cubemap-ktx2", "normal");
    expect(steps.map((s) => s.tool)).toEqual(["ctt", "node", "basisu"]);
    expect(steps[1]?.args).toEqual([SPLIT_CUBEMAP_SCRIPT, "cube.dds", "face"]);
    expect(steps[2]?.args).toEqual(
      expect.arrayContaining(["-cubemap", "face_0.dds", "face_5.dds"]),
    );
  });

  it("only ever runs our own script with node", () => {
    for (const preset of PRESETS) {
      for (const step of planSteps(preset, "normal", { frameCount: 2 })) {
        if (step.tool === "node") {
          expect(step.args[0]).toBe(SPLIT_CUBEMAP_SCRIPT);
        }
      }
    }
  });

  it("extracts every animation frame, then builds one texture array", () => {
    const steps = planSteps("webp-anim-bc7-array-dds", "normal", { frameCount: 3 });
    expect(steps.map((s) => s.tool)).toEqual(["vips", "vips", "vips", "ctt"]);
    expect(steps[3]?.args.slice(0, 3)).toEqual(["frame_0.png", "frame_1.png", "frame_2.png"]);
  });

  it("refuses to plan an animation without the probe result", () => {
    expect(() => planSteps("webp-anim-bc7-array-dds", "normal")).toThrow(/frame count/);
  });

  it("decodes JPEG XL with djxl before ctt", () => {
    expect(planSteps("jxl-bc7-dds", "normal").map((s) => s.tool)).toEqual(["djxl", "ctt"]);
  });
});

describe("file names", () => {
  it("keeps the input extension, which basisu relies on", () => {
    expect(inputFileName("exr-astchdr6x6-ktx2")).toBe("in.exr");
  });

  it("uses the container named by the preset", () => {
    expect(outputFileName("png-astc6x6-ktx2")).toBe("out.ktx2");
    expect(outputFileName("png-bc7-dds")).toBe("out.dds");
  });
});

describe("probe", () => {
  it("only probes animated inputs", () => {
    expect(probeStep("webp-anim-bc7-array-dds")?.tool).toBe("vipsheader");
    expect(probeStep("png-bc7-dds")).toBeUndefined();
  });

  it("parses a frame count and enforces the cap", () => {
    expect(parseFrameCount("4\n", 10)).toBe(4);
    expect(() => parseFrameCount("11", 10)).toThrow(/limit/);
    expect(() => parseFrameCount("abc", 10)).toThrow(/frame count/);
    expect(() => parseFrameCount("0", 10)).toThrow(/frame count/);
  });
});

describe("isPreset", () => {
  it("accepts known presets only", () => {
    expect(isPreset("png-bc7-dds")).toBe(true);
    expect(isPreset("png-bc7-dds; rm -rf /")).toBe(false);
  });
});
