import { describe, expect, it } from "vite-plus/test";
import { listFormats } from "../server/services/plan/catalog.ts";
import {
  BC3NM_SWIZZLE,
  CUBEMAP_FACES,
  FLOAT_BYTES_PER_PIXEL,
  MAX_CUBEMAP_FACE_SIZE,
  MAX_PROJECTION_BYTES,
  MAX_TARGET_PIXELS,
} from "../server/services/plan/limits.ts";
import {
  CUBEMAP_PROJECTION_MS_PER_MEGAPIXEL,
  MS_PER_MEGAPIXEL,
  checkCost,
  checkJobSize,
  encodedSize,
  estimateEncodeMs,
} from "../server/services/plan/cost.ts";
import { ApiError, fromZodError } from "../server/services/data/errors.ts";
import { type OutputSpec } from "../server/services/plan/schema.ts";
import { type SourceInfo, resolveOutput } from "../server/services/plan/resolve.ts";
import { submitJobSchema } from "../server/services/plan/schema.ts";
import { type PlanJob, planSteps } from "../server/services/plan/routing.ts";
import type { InputKind } from "../server/services/uploads/sniff.ts";

// Slice 2 of M4 (docs/roadmap/v2.md): swizzle, normalLayout and cubemapFaceSize.

function source(kind: InputKind): SourceInfo {
  const dynamicRange = kind === "exr" || kind === "radiance" ? "hdr" : "sdr";
  return { kind, dynamicRange, mayBeAnimated: false };
}

const resolve = (spec: OutputSpec, kind: InputKind = "png") =>
  resolveOutput(spec, source(kind), "outputs.0");

function job(kind: InputKind, spec: OutputSpec): PlanJob {
  return { source: source(kind), output: resolve(spec, kind).output };
}

function rejection(spec: OutputSpec, kind: InputKind = "png"): ApiError {
  try {
    resolve(spec, kind);
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected resolveOutput to reject");
}

const upload = "11111111-1111-4111-8111-111111111111";
const schemaIssues = (output: unknown) => {
  const result = submitJobSchema.safeParse({ inputs: [upload], outputs: [output] });
  return result.success ? undefined : fromZodError(result.error).issues;
};

describe("swizzle: schema", () => {
  it("takes exactly four characters from rgba01", () => {
    for (const swizzle of ["rgba", "bgra", "0r0g", "rgb1", "r000", "1111", "0ggr"]) {
      expect(schemaIssues({ swizzle })).toBeUndefined();
    }
  });

  it("rejects the wrong length, other characters, upper case and spaces", () => {
    for (const swizzle of ["", "rgb", "rgbaa", "rgbx", "RGBA", "rg a", "rg;a", "--rg", "2rgb"]) {
      const issues = schemaIssues({ swizzle });
      expect(issues?.some((issue) => issue.path === "outputs.0.swizzle")).toBe(true);
    }
    expect(schemaIssues({ swizzle: 1234 })).toBeDefined();
  });

  it("rejects unknown fields and values of the new enums and sizes", () => {
    expect(schemaIssues({ swizzles: "rgba" })).toBeDefined();
    expect(schemaIssues({ normalLayout: "dxt5nm" })).toContainEqual(
      expect.objectContaining({ path: "outputs.0.normalLayout", allowed: ["rg", "bc3nm"] }),
    );
    for (const cubemapFaceSize of [0, -1, 1.5, MAX_CUBEMAP_FACE_SIZE + 1, "64"]) {
      expect(schemaIssues({ cubemapFaceSize })).toBeDefined();
    }
    expect(schemaIssues({ cubemapFaceSize: MAX_CUBEMAP_FACE_SIZE })).toBeUndefined();
  });

  it("keeps six faces of the largest face size within the pixel limit", () => {
    expect(CUBEMAP_FACES * MAX_CUBEMAP_FACE_SIZE ** 2).toBeLessThanOrEqual(MAX_TARGET_PIXELS);
  });
});

describe("swizzle: rules", () => {
  it("is stored as given, and nothing is stored without it", () => {
    expect(resolve({ swizzle: "bgra" }).output.swizzle).toBe("bgra");
    expect(resolve({}).output.swizzle).toBeUndefined();
  });

  // DDS and KTX2 sources are not tried: ctt cannot swizzle a compressed input
  // (docs/ISSUES.md, ctt draft), and an uncompressed one is not told apart at submit.
  it("works with PNG, JPEG and EXR sources", () => {
    expect(resolve({ swizzle: "rgb1", format: "rgba16float" }, "exr").output.swizzle).toBe("rgb1");
    expect(resolve({ swizzle: "bgra" }, "jpeg").output.swizzle).toBe("bgra");
  });

  it("is refused with a basisu format", () => {
    expect(rejection({ swizzle: "rgba", format: "astc_hdr_4x4" }, "exr").issues[0].path).toBe(
      "outputs.0.swizzle",
    );
  });

  it("is refused for formats that store fewer than four channels", () => {
    for (const format of ["bc5", "bc4", "bc6h", "etc2_rgb", "rg8unorm", "r8unorm", "eac_rg"]) {
      const source = format === "bc6h" ? "exr" : "png";
      expect(rejection({ swizzle: "rgb1", format }, source).issues[0].path).toBe(
        "outputs.0.swizzle",
      );
    }
    const normal = rejection({ usage: "normal", normalLayout: "rg", swizzle: "rgb1" });
    expect(normal.issues[0].path).toBe("outputs.0.swizzle");
    expect(normal.issues[0].message).toContain("stores 2 channels");
  });

  it("is accepted for four-channel formats", () => {
    for (const format of ["bc1", "bc3", "bc7", "etc2_rgba", "astc_4x4", "rgba8unorm"]) {
      expect(resolve({ swizzle: "bgra", format }).output.swizzle).toBe("bgra");
    }
  });

  it("is refused together with alpha, which would change the channels again", () => {
    expect(rejection({ swizzle: "rgba", alpha: "straight" }).issues[0].path).toBe(
      "outputs.0.alpha",
    );
  });
});

describe("normalLayout", () => {
  it("rg is today's behaviour: BC5, no swizzle", () => {
    const { output } = resolve({ usage: "normal", normalLayout: "rg" });
    expect(output.format).toBe("bc5");
    expect(output.swizzle).toBeUndefined();
    expect(resolve({ usage: "normal" }).output).toEqual({
      ...output,
      normalLayout: undefined,
    });
  });

  it("bc3nm picks BC3, reads the map as linear and sets the swizzle", () => {
    const { output } = resolve({ usage: "normal", normalLayout: "bc3nm" });
    expect(output.format).toBe("bc3");
    expect(output.colorSpace).toBe("linear");
    expect(output.swizzle).toBe(BC3NM_SWIZZLE);
    expect(output.normalLayout).toBe("bc3nm");
  });

  it("needs usage normal", () => {
    expect(rejection({ normalLayout: "bc3nm" }).issues[0].path).toBe("outputs.0.normalLayout");
    expect(rejection({ usage: "mask", normalLayout: "rg" }).issues[0].path).toBe(
      "outputs.0.normalLayout",
    );
  });

  it("makes bc3nm a BC3 texture only", () => {
    expect(resolve({ usage: "normal", normalLayout: "bc3nm", format: "bc3" }).output.format).toBe(
      "bc3",
    );
    expect(rejection({ usage: "normal", normalLayout: "bc3nm", format: "bc5" }).issues[0]).toEqual(
      expect.objectContaining({ path: "outputs.0.format", allowed: ["bc3"] }),
    );
  });

  it("cannot be combined with swizzle (bc3nm) or alpha", () => {
    expect(
      rejection({ usage: "normal", normalLayout: "bc3nm", swizzle: "rgba" }).issues[0].path,
    ).toBe("outputs.0.swizzle");
    expect(
      rejection({ usage: "normal", normalLayout: "bc3nm", alpha: "straight" }).issues[0].path,
    ).toBe("outputs.0.alpha");
  });

  it("allows an explicit swizzle with layout rg", () => {
    expect(
      resolve({ usage: "normal", normalLayout: "rg", swizzle: "rg01", format: "bc7" }).output
        .swizzle,
    ).toBe("rg01");
  });
});

describe("cubemapFaceSize: rules", () => {
  it("is stored for a panorama", () => {
    const { output } = resolve(
      { cubemap: "panorama", format: "bc6h", cubemapFaceSize: 512 },
      "exr",
    );
    expect(output.cubemapFaceSize).toBe(512);
  });

  it("needs a panorama cubemap", () => {
    expect(rejection({ cubemapFaceSize: 512 }).issues[0].path).toBe("outputs.0.cubemapFaceSize");
    expect(rejection({ cubemap: "cross", cubemapFaceSize: 512 }).issues[0].path).toBe(
      "outputs.0.cubemapFaceSize",
    );
  });

  it("works with maxSize on the panorama", () => {
    const { output } = resolve({ cubemap: "panorama", maxSize: 2048, cubemapFaceSize: 256 });
    expect(output.maxSize).toBe(2048);
    expect(output.cubemapFaceSize).toBe(256);
  });
});

describe("routing: new ctt flags", () => {
  it("passes swizzle with the input alpha declared opaque", () => {
    const [step] = planSteps(job("png", { format: "bc7", swizzle: "bgra" }));
    expect(step.tool).toBe("ctt");
    expect(step.args).toEqual(
      expect.arrayContaining(["--swizzle", "bgra", "--input-alpha", "opaque"]),
    );
  });

  it("builds bc3nm as BC3, linear, with swizzle 0ggr", () => {
    const [step] = planSteps(job("png", { usage: "normal", normalLayout: "bc3nm" }));
    expect(step.args).toEqual([
      "in.png",
      "-o",
      "out.dds",
      "-f",
      "bc3",
      "--quality",
      "basic",
      "--mipmap",
      "--swizzle",
      "0ggr",
      "--input-alpha",
      "opaque",
      "--input-color-space",
      "linear",
    ]);
  });

  it("leaves rg normal maps exactly as before", () => {
    const [step] = planSteps(job("png", { usage: "normal", normalLayout: "rg" }));
    expect(step.args).toEqual([
      "in.png",
      "-o",
      "out.dds",
      "-f",
      "bc5",
      "--quality",
      "basic",
      "--mipmap",
      "--input-color-space",
      "linear",
    ]);
  });

  it("passes the face size to the ctt panorama projection", () => {
    const [step] = planSteps(
      job("exr", { format: "bc6h", cubemap: "panorama", cubemapFaceSize: 512 }),
    );
    expect(step.args).toEqual(
      expect.arrayContaining([
        "--cubemap",
        "--cubemap-layout",
        "equirectangular",
        "--cubemap-face-size",
        "512",
      ]),
    );
  });

  it("passes the face size to the float cubemap made before basisu", () => {
    const steps = planSteps(
      job("exr", { format: "astc_hdr_6x6", cubemap: "panorama", cubemapFaceSize: 128 }),
    );
    expect(steps[0].tool).toBe("ctt");
    expect(steps[0].args).toEqual(expect.arrayContaining(["--cubemap-face-size", "128"]));
    expect(steps.at(-1)?.tool).toBe("basisu");
    expect(steps.at(-1)?.args).not.toContain("--cubemap-face-size");
  });

  it("adds no flag for a panorama without a face size", () => {
    const [step] = planSteps(job("exr", { format: "bc6h", cubemap: "panorama" }));
    expect(step.args).not.toContain("--cubemap-face-size");
    expect(step.args).not.toContain("--swizzle");
  });

  it("runs the swizzle on the resized file", () => {
    const steps = planSteps(job("png", { maxSize: 64, swizzle: "bgra" }), {
      size: { width: 128, height: 128 },
    });
    expect(steps.map((step) => step.tool)).toEqual(["node", "ctt"]);
    expect(steps[1].args.slice(0, 1)).toEqual(["resized_0.png"]);
    expect(steps[1].args).toContain("--swizzle");
  });
});

describe("cost: the cubemap face size is the output size", () => {
  const measured = { width: 4096, height: 2048 };

  it("without a face size, the faces are a quarter of the panorama's width", () => {
    const output = resolve({ cubemap: "panorama", format: "bc6h" }, "exr").output;
    expect(encodedSize(measured, output, 1)).toEqual({ width: 1024, height: 1024, layers: 6 });
    expect(encodedSize({ width: 1023, height: 512 }, output, 1).width).toBe(255);
    expect(encodedSize({ width: 3, height: 2 }, output, 1).width).toBe(1);
  });

  it("with a face size, the encoder sees six faces of that size", () => {
    const output = resolve(
      { cubemap: "panorama", format: "bc6h", cubemapFaceSize: 512 },
      "exr",
    ).output;
    expect(encodedSize(measured, output, 1)).toEqual({ width: 512, height: 512, layers: 6 });
  });

  it("adds the projection to the faces' cost, which the encode alone would miss", () => {
    const size = { width: 1024, height: 1024, layers: 6 };
    const base = { tool: "ctt", format: "bc7", quality: "normal" } as const;
    expect(estimateEncodeMs({ ...base, cubemap: "panorama" }, size)).toBeGreaterThan(
      estimateEncodeMs(base, size),
    );
  });

  it("counts the float projection of the largest face size in the estimate", () => {
    const output = resolve({
      cubemap: "panorama",
      format: "bc7",
      cubemapFaceSize: MAX_CUBEMAP_FACE_SIZE,
    }).output;
    const check = checkJobSize(output, { width: 64, height: 32 }, 1);
    const faces = (CUBEMAP_FACES * MAX_CUBEMAP_FACE_SIZE ** 2) / 1_000_000;
    expect(check.ok && check.estimateMs).toBeGreaterThanOrEqual(
      faces * (MS_PER_MEGAPIXEL.ctt_bc7.normal + CUBEMAP_PROJECTION_MS_PER_MEGAPIXEL) - 1,
    );
  });

  it("keeps the float faces of the largest face size within the memory budget", () => {
    const bytes = CUBEMAP_FACES * MAX_CUBEMAP_FACE_SIZE ** 2 * FLOAT_BYTES_PER_PIXEL;
    expect(bytes).toBeLessThanOrEqual(MAX_PROJECTION_BYTES);
    expect(MAX_CUBEMAP_FACE_SIZE).toBe(2364);
  });
});

describe("checkJobSize: a panorama is decoded whole", () => {
  const huge = { width: 20000, height: 20000 }; // 400 MP, over MAX_SOURCE_PIXELS

  it("refuses an oversized panorama even with only a face size", () => {
    const output = resolve({ cubemap: "panorama", cubemapFaceSize: 64, format: "bc7" }).output;
    const check = checkJobSize(output, huge, 1);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.message).toContain("over the limit");
  });

  it("refuses it with no face size and with a basisu HDR format", () => {
    const plain = resolve({ cubemap: "panorama", format: "bc7" }).output;
    expect(checkJobSize(plain, huge, 1).ok).toBe(false);
    const hdr = resolve(
      { cubemap: "panorama", format: "astc_hdr_6x6", cubemapFaceSize: 64 },
      "exr",
    ).output;
    expect(checkJobSize(hdr, huge, 1).ok).toBe(false);
  });

  // Regression: a 65536x1 strip passed, though ctt would project six 16384x16384 float
  // faces from it (about 24 GiB).
  it("refuses a thin panorama whose default faces are over the cap", () => {
    const strip = { width: 65536, height: 1 };
    const output = resolve({ cubemap: "panorama", format: "bc7", compression: "lzma" }).output;
    const check = checkJobSize(output, strip, 1);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.message).toContain("faces of 16384x16384");

    const sized = resolve({ cubemap: "panorama", format: "bc7", cubemapFaceSize: 512 }).output;
    expect(checkJobSize(sized, strip, 1).ok).toBe(true);
  });

  it("allows default faces up to the cap and no further", () => {
    const output = resolve({ cubemap: "panorama", format: "bc7" }).output;
    const widest = MAX_CUBEMAP_FACE_SIZE * 4;
    expect(checkJobSize(output, { width: widest, height: widest / 2 }, 1).ok).toBe(true);
    expect(checkJobSize(output, { width: widest + 4, height: widest / 2 }, 1).ok).toBe(false);
  });

  it("refuses it with maxSize too, as before", () => {
    const output = resolve({ cubemap: "panorama", maxSize: 1024, format: "bc7" }).output;
    expect(checkJobSize(output, huge, 1).ok).toBe(false);
  });

  it("adds decode time for a panorama that is not resized", () => {
    const measured = { width: 8000, height: 4000 };
    const panorama = resolve({ cubemap: "panorama", format: "bc7", cubemapFaceSize: 256 }).output;
    const withDecode = checkJobSize(panorama, measured, 1);
    const encodeOnly = checkCost(panorama, encodedSize(measured, panorama, 1));
    expect(withDecode.ok && encodeOnly.ok && withDecode.estimateMs > encodeOnly.estimateMs).toBe(
      true,
    );
  });

  it("leaves an ordinary job's size alone: no decode cost, no source limit", () => {
    const output = resolve({ format: "bc7" }).output;
    const check = checkJobSize(output, { width: 4096, height: 4096 }, 1);
    expect(check).toEqual(checkCost(output, { width: 4096, height: 4096, layers: 1 }));
  });

  it("does not apply the target-size limit to an unresized panorama", () => {
    const output = resolve({ cubemap: "panorama", format: "bc6h" }, "exr").output;
    expect(checkJobSize(output, { width: 9000, height: 4500 }, 1).ok).toBe(true);
  });
});

describe("GET /api/formats and list_formats", () => {
  const catalog = listFormats();

  it("lists the new options and limits", () => {
    expect(catalog.options.normalLayout).toEqual(["rg", "bc3nm"]);
    expect(Object.keys(catalog.channelOptions)).toEqual([
      "swizzle",
      "normalLayout",
      "cubemapFaceSize",
    ]);
    expect(catalog.limits.maxCubemapFaceSize).toBe(MAX_CUBEMAP_FACE_SIZE);
    expect(catalog.channelOptions.swizzle).toContain("rgba01");
    expect(catalog.channelOptions.normalLayout).toContain(BC3NM_SWIZZLE);
  });
});
