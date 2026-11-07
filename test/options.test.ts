import { describe, expect, it } from "vite-plus/test";
import { ApiError, fromZodError } from "../server/services/errors.ts";
import {
  type OutputSpec,
  type SourceInfo,
  createUploadSchema,
  resolveOutput,
  submitJobSchema,
} from "../server/services/options.ts";

const PNG: SourceInfo = { kind: "png", dynamicRange: "sdr", mayBeAnimated: false };
const GIF: SourceInfo = { kind: "gif", dynamicRange: "sdr", mayBeAnimated: true };
const EXR: SourceInfo = { kind: "exr", dynamicRange: "hdr", mayBeAnimated: false };
const DDS_HDR: SourceInfo = { kind: "dds", dynamicRange: "hdr", mayBeAnimated: false };
const DDS_SDR: SourceInfo = { kind: "dds", dynamicRange: "sdr", mayBeAnimated: false };

const resolve = (spec: OutputSpec, source: SourceInfo = PNG) =>
  resolveOutput(spec, source, "outputs.0");

/** Runs resolveOutput and returns the ApiError it throws. */
function rejection(spec: OutputSpec, source: SourceInfo = PNG): ApiError {
  try {
    resolve(spec, source);
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected resolveOutput to reject");
}

describe("resolveOutput: defaults", () => {
  it("fills every default for an empty request: BC7 in DDS, normal quality, mipmaps", () => {
    expect(resolve({})).toEqual({
      output: {
        format: "bc7",
        tool: "ctt",
        container: "dds",
        usage: "color",
        quality: "normal",
        mipmaps: true,
        supercompression: "none",
        frames: "array",
        flipY: false,
      },
      notes: [],
    });
  });

  it.each([
    ["normal", "bc5", "linear"],
    ["mask", "bc4", "linear"],
  ] as const)("usage %s picks %s and reads the source as %s", (usage, format, colorSpace) => {
    expect(resolve({ usage }).output).toMatchObject({ format, colorSpace });
  });

  it("usage hdr picks BC6H for an HDR source", () => {
    expect(resolve({ usage: "hdr" }, EXR).output.format).toBe("bc6h");
  });

  it("switches KTX2-only formats to KTX2 and says so", () => {
    const { output, notes } = resolve({ format: "astc_6x6" });
    expect(output.container).toBe("ktx2");
    expect(notes).toEqual(["astc_6x6 can only be written as KTX2, so the output is KTX2."]);
  });
});

describe("resolveOutput: rules", () => {
  it("rejects unknown formats with the list of formats", () => {
    const error = rejection({ format: "bc8" });
    expect(error.issues[0]).toMatchObject({ path: "outputs.0.format" });
    expect(error.issues[0].allowed).toContain("bc7");
  });

  it("explains formats v1 does not write", () => {
    expect(rejection({ format: "etc2_rgb_a1" }).message).toMatch(/no encoder/);
    expect(rejection({ format: "etc1s" }).message).toMatch(/Basis Universal/);
  });

  it("rejects KTX2-only formats in an explicit DDS and suggests KTX2", () => {
    const error = rejection({ format: "etc2_rgba", container: "dds" });
    expect(error.issues[0]).toEqual({
      path: "outputs.0.container",
      message: "etc2_rgba can only be written as KTX2.",
      allowed: ["ktx2"],
    });
  });

  it("rejects HDR outputs from SDR sources", () => {
    expect(rejection({ format: "bc6h" }).message).toMatch(/HDR outputs from SDR sources/);
    expect(rejection({ format: "astc_hdr_6x6" }).message).toMatch(/HDR outputs from SDR sources/);
    expect(rejection({ usage: "hdr" }).issues[0].path).toBe("outputs.0.usage");
  });

  it("rejects SDR compression of HDR images, but lets HDR textures be re-encoded", () => {
    expect(rejection({ format: "bc7" }, EXR).message).toMatch(/SDR format/);
    expect(resolve({ format: "bc7" }, DDS_HDR).output.format).toBe("bc7");
  });

  it("lets uncompressed formats take either range", () => {
    expect(resolve({ format: "rgba16float" }).output.format).toBe("rgba16float");
    expect(resolve({ format: "rgba8unorm" }, EXR).output.format).toBe("rgba8unorm");
  });

  it("gives basisu formats EXR or Radiance sources only", () => {
    expect(rejection({ format: "astc_hdr_4x4" }, DDS_HDR).message).toMatch(/basisu/);
    expect(resolve({ format: "astc_hdr_4x4" }, EXR).output.tool).toBe("basisu");
  });

  it("rejects alpha and colorSpace for basisu HDR formats", () => {
    expect(rejection({ format: "astc_hdr_6x6", alpha: "straight" }, EXR).issues[0]).toMatchObject({
      path: "outputs.0.alpha",
      allowed: ["opaque"],
    });
    expect(rejection({ format: "astc_hdr_6x6", colorSpace: "srgb" }, EXR).issues[0].path).toBe(
      "outputs.0.colorSpace",
    );
    expect(resolve({ format: "astc_hdr_6x6", alpha: "opaque" }, EXR).output.alpha).toBe("opaque");
  });

  it("allows supercompression only in KTX2, from each tool's own set", () => {
    expect(rejection({ format: "bc7", supercompression: "zstd" }).issues[0].allowed).toEqual([
      "none",
    ]);
    expect(
      resolve({ format: "bc7", container: "ktx2", supercompression: "zlib" }).output,
    ).toMatchObject({
      supercompression: "zlib",
    });
    expect(
      rejection({ format: "astc_hdr_4x4", supercompression: "zlib" }, EXR).issues[0].allowed,
    ).toEqual(["none", "zstd"]);
    expect(
      rejection({ format: "uastc_hdr_6x6", supercompression: "zstd" }, EXR).issues[0].allowed,
    ).toEqual(["none"]);
  });

  it("needs mipmaps on for a mip filter", () => {
    expect(rejection({ mipmaps: false, mipFilter: "lanczos3" }).issues[0].path).toBe(
      "outputs.0.mipFilter",
    );
  });

  it("allows flipY only for sources libvips can read", () => {
    expect(resolve({ flipY: true }).output.flipY).toBe(true);
    expect(rejection({ format: "bc6h", flipY: true }, EXR).issues[0].path).toBe("outputs.0.flipY");
    expect(rejection({ flipY: true }, DDS_SDR).issues[0].path).toBe("outputs.0.flipY");
  });

  it("turns an animated input into a cubemap only from its first frame", () => {
    expect(rejection({ cubemap: "cross" }, GIF).issues[0]).toMatchObject({
      path: "outputs.0.frames",
      allowed: ["first"],
    });
    expect(resolve({ cubemap: "cross", frames: "first" }, GIF).output.cubemap).toBe("cross");
  });
});

describe("request schemas", () => {
  const upload = "0195f3a0-7c2e-7a8b-9c4d-123456789abc";

  it("takes exactly one input and one output in v1", () => {
    expect(submitJobSchema.safeParse({ inputs: [upload], outputs: [{}] }).success).toBe(true);
    const two = submitJobSchema.safeParse({ inputs: [upload], outputs: [{}, {}] });
    expect(two.success).toBe(false);
    if (!two.success) {
      expect(fromZodError(two.error).issues[0]).toMatchObject({
        path: "outputs",
        message: "v1 writes exactly one output per job; submit one job per output.",
      });
    }
  });

  it("lists allowed values for enum fields and rejects unknown fields", () => {
    const bad = submitJobSchema.safeParse({
      inputs: [upload],
      outputs: [{ quality: "max", lzma: true }],
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const issues = fromZodError(bad.error).issues;
      expect(issues).toContainEqual(
        expect.objectContaining({ path: "outputs.0.quality", allowed: ["fast", "normal", "high"] }),
      );
      expect(issues.some((issue) => issue.path === "outputs.0")).toBe(true); // unknown key
    }
  });

  it("checks upload sizes", () => {
    expect(createUploadSchema.safeParse({ fileName: "a.png", size: 10 }).success).toBe(true);
    expect(createUploadSchema.safeParse({ fileName: "a.png", size: 0 }).success).toBe(false);
    expect(createUploadSchema.safeParse({ fileName: "a.png", size: 2 ** 40 }).success).toBe(false);
  });
});
