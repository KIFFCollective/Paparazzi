import { describe, expect, it } from "vite-plus/test";
import { ApiError, fromZodError } from "../server/services/data/errors.ts";
import { type OutputSpec } from "../server/services/plan/schema.ts";
import { type SourceInfo, resolveOutput } from "../server/services/plan/resolve.ts";
import { createUploadSchema, submitJobSchema } from "../server/services/plan/schema.ts";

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

  it("takes exactly one input and one to four outputs", () => {
    expect(submitJobSchema.safeParse({ inputs: [upload], outputs: [{}] }).success).toBe(true);
    const four = submitJobSchema.safeParse({ inputs: [upload], outputs: [{}, {}, {}, {}] });
    expect(four.success).toBe(true);
    expect(submitJobSchema.safeParse({ inputs: [upload], outputs: [] }).success).toBe(false);
    const five = submitJobSchema.safeParse({ inputs: [upload], outputs: [{}, {}, {}, {}, {}] });
    expect(five.success).toBe(false);
    if (!five.success) {
      expect(fromZodError(five.error).issues[0]).toMatchObject({
        path: "outputs",
        message: "A job writes at most 4 outputs.",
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

describe("resolveOutput: resize and power of two", () => {
  it("stores nothing for a request without them", () => {
    const { output } = resolve({ powerOfTwo: "none" });
    expect(output).not.toHaveProperty("powerOfTwo");
    expect(output).not.toHaveProperty("maxSize");
  });

  it("stores maxSize", () => {
    expect(resolve({ maxSize: 1024 }).output.maxSize).toBe(1024);
  });

  it("stores width and height with fit defaulting to contain", () => {
    expect(resolve({ width: 512, height: 256 }).output).toMatchObject({
      width: 512,
      height: 256,
      fit: "contain",
    });
    expect(resolve({ width: 512, height: 256, fit: "cover" }).output.fit).toBe("cover");
  });

  it("stores powerOfTwo with the method defaulting to stretch", () => {
    expect(resolve({ powerOfTwo: "nearest" }).output).toMatchObject({
      powerOfTwo: "nearest",
      powerOfTwoMethod: "stretch",
    });
    expect(resolve({ powerOfTwo: "up", powerOfTwoMethod: "pad" }).output.powerOfTwoMethod).toBe(
      "pad",
    );
  });

  it("works for every source libvips can read, including animations", () => {
    for (const kind of ["png", "jpeg", "tiff", "gif", "webp", "avif", "jxl"] as const) {
      const source: SourceInfo = { kind, dynamicRange: "sdr", mayBeAnimated: false };
      expect(resolve({ maxSize: 64 }, source).output.maxSize).toBe(64);
    }
    expect(resolve({ maxSize: 64 }, GIF).output.maxSize).toBe(64);
  });

  it("rejects maxSize together with width or height", () => {
    expect(rejection({ maxSize: 64, width: 64, height: 64 }).issues[0].path).toBe(
      "outputs.0.maxSize",
    );
  });

  it("rejects width without height and height without width", () => {
    expect(rejection({ width: 64 }).issues[0]).toMatchObject({ path: "outputs.0.height" });
    expect(rejection({ height: 64 }).issues[0]).toMatchObject({ path: "outputs.0.width" });
  });

  it("rejects fit without a box", () => {
    expect(rejection({ fit: "cover" }).issues[0].path).toBe("outputs.0.fit");
    expect(rejection({ maxSize: 64, fit: "cover" }).issues[0].path).toBe("outputs.0.fit");
  });

  it("rejects powerOfTwoMethod without a rounding mode", () => {
    expect(rejection({ powerOfTwoMethod: "pad" }).issues[0].path).toBe(
      "outputs.0.powerOfTwoMethod",
    );
    expect(rejection({ powerOfTwo: "none", powerOfTwoMethod: "pad" }).issues[0].path).toBe(
      "outputs.0.powerOfTwoMethod",
    );
  });

  it("rejects a box over the pixel limit even when each side is allowed", () => {
    const error = rejection({ width: 16384, height: 16384, fit: "fill" });
    expect(error.issues[0].path).toBe("outputs.0.width");
    expect(error.issues[0].message).toContain("pixels");
  });

  it("rejects resizing HDR sources with a clear message (DECISIONS 2026-12-09)", () => {
    for (const spec of [{ maxSize: 64 }, { width: 8, height: 8 }, { powerOfTwo: "up" as const }]) {
      const error = rejection({ ...spec, usage: "hdr" }, EXR);
      expect(error.issues[0].message).toContain("Resizing HDR sources is not available");
    }
    const radiance: SourceInfo = { kind: "radiance", dynamicRange: "hdr", mayBeAnimated: false };
    expect(rejection({ maxSize: 64, usage: "hdr" }, radiance).issues[0].message).toContain(
      "radiance",
    );
  });

  it("rejects sources no tool can resize", () => {
    const bmp: SourceInfo = { kind: "bmp", dynamicRange: "sdr", mayBeAnimated: false };
    expect(rejection({ maxSize: 64 }, bmp).issues[0].message).toContain("bmp");
    expect(rejection({ maxSize: 64 }, DDS_SDR).issues[0].message).toContain("dds");
    expect(rejection({ maxSize: 64, format: "bc6h" }, DDS_HDR).issues[0].message).toContain("dds");
  });

  it("lets a cubemap use maxSize but not a box or powerOfTwo", () => {
    expect(resolve({ cubemap: "panorama", maxSize: 2048 }).output.maxSize).toBe(2048);
    expect(rejection({ cubemap: "panorama", width: 64, height: 32 }).issues[0].path).toBe(
      "outputs.0.width",
    );
    expect(rejection({ cubemap: "panorama", powerOfTwo: "up" }).issues[0].path).toBe(
      "outputs.0.powerOfTwo",
    );
  });
});

describe("submitJobSchema: size fields", () => {
  const upload = "3f0c7f0e-6a2b-4c53-9a43-0d2c5f6b8a11";
  const parse = (output: object) =>
    submitJobSchema.safeParse({ inputs: [upload], outputs: [output] });

  it("accepts whole numbers from 1 to the largest side", () => {
    expect(parse({ maxSize: 1 }).success).toBe(true);
    expect(parse({ maxSize: 16384 }).success).toBe(true);
  });

  it.each([0, -5, 1.5, 16385, "512", Number.NaN])("rejects maxSize %s", (value) => {
    expect(parse({ maxSize: value }).success).toBe(false);
  });

  it("rejects zero and negative width and height", () => {
    expect(parse({ width: 0, height: 10 }).success).toBe(false);
    expect(parse({ width: 10, height: -1 }).success).toBe(false);
  });

  it("rejects unknown enum values and unknown fields", () => {
    expect(parse({ fit: "crop" }).success).toBe(false);
    expect(parse({ powerOfTwo: "round" }).success).toBe(false);
    expect(parse({ powerOfTwoMethod: "crop" }).success).toBe(false);
    expect(parse({ scale: 2 }).success).toBe(false);
  });
});

describe("resolveOutput: review fixes", () => {
  it("names the HDR resize problem even when no format or usage is given", () => {
    for (const spec of [{ maxSize: 64 }, { width: 8, height: 8 }, { fit: "cover" as const }]) {
      expect(rejection(spec, EXR).issues[0].message).toContain(
        "Resizing HDR sources is not available",
      );
    }
    // Without a resize option the format rule still speaks.
    expect(rejection({}, EXR).issues[0].path).toBe("outputs.0.format");
  });

  it("allows maxSize on a panorama cubemap only", () => {
    expect(resolve({ cubemap: "panorama", maxSize: 999 }).output.maxSize).toBe(999);
    for (const cubemap of ["cross", "strip"] as const) {
      const error = rejection({ cubemap, maxSize: 999 });
      expect(error.issues[0].path).toBe("outputs.0.maxSize");
      expect(error.issues[0].message).toContain(cubemap);
    }
  });

  it("applies the power-of-two rounding to the submit-time size check of fill and cover", () => {
    // 8000 x 8000 is under the pixel limit, but rounds up to 8192 x 8192... which is the limit.
    expect(resolve({ width: 8000, height: 8000, fit: "fill", powerOfTwo: "up" }).output.width).toBe(
      8000,
    );
    // 8200 x 4000 is allowed alone, and rounds up to 16384 x 4096, which is allowed too.
    expect(
      resolve({ width: 8200, height: 4000, fit: "cover", powerOfTwo: "up" }).output.width,
    ).toBe(8200);
    // 8200 x 8000 is 65.6 MP, but rounds up to 16384 x 8192 = 134 MP.
    for (const fit of ["fill", "cover"] as const) {
      const error = rejection({ width: 8200, height: 8000, fit, powerOfTwo: "up" });
      expect(error.issues[0].path).toBe("outputs.0.width");
      expect(error.issues[0].message).toContain("pixels");
    }
  });

  it("leaves a contain box to the job, where the input's shape is known", () => {
    expect(resolve({ width: 8200, height: 8000, powerOfTwo: "up" }).output.fit).toBe("contain");
  });
});
