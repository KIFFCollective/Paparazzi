import { describe, expect, it } from "vite-plus/test";
import { listFormats } from "../server/services/catalog.ts";
import {
  BC3NM_SWIZZLE,
  CUBEMAP_FACES,
  MAX_CUBEMAP_FACE_SIZE,
  MAX_TARGET_PIXELS,
} from "../server/services/constants.ts";
import { checkCost, encodedSize } from "../server/services/cost.ts";
import { ApiError, fromZodError } from "../server/services/errors.ts";
import {
  type OutputSpec,
  type SourceInfo,
  resolveOutput,
  submitJobSchema,
} from "../server/services/options.ts";
import { type PlanJob, planSteps } from "../server/services/routing.ts";
import type { InputKind } from "../server/services/sniff.ts";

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
    expect(CUBEMAP_FACES * (MAX_CUBEMAP_FACE_SIZE + 1) ** 2).toBeGreaterThan(MAX_TARGET_PIXELS);
  });
});

describe("swizzle: rules", () => {
  it("is stored as given, and nothing is stored without it", () => {
    expect(resolve({ swizzle: "bgra" }).output.swizzle).toBe("bgra");
    expect(resolve({}).output.swizzle).toBeUndefined();
  });

  it("works with every ctt source, HDR sources included", () => {
    expect(resolve({ swizzle: "rgb1", format: "rgba16float" }, "exr").output.swizzle).toBe("rgb1");
    expect(resolve({ swizzle: "bgra" }, "jpeg").output.swizzle).toBe("bgra");
  });

  it("is refused with a basisu format", () => {
    expect(rejection({ swizzle: "rgba", format: "astc_hdr_4x4" }, "exr").issues[0].path).toBe(
      "outputs.0.swizzle",
    );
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
    expect(resolve({ usage: "normal", normalLayout: "rg", swizzle: "rg01" }).output.swizzle).toBe(
      "rg01",
    );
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
    expect(steps.map((step) => step.tool)).toEqual(["vips", "ctt"]);
    expect(steps[1].args.slice(0, 1)).toEqual(["resized_0.png"]);
    expect(steps[1].args).toContain("--swizzle");
  });
});

describe("cost: the cubemap face size is the output size", () => {
  const measured = { width: 4096, height: 2048 };

  it("without a face size, the cost is the panorama's own size", () => {
    const output = resolve({ cubemap: "panorama", format: "bc6h" }, "exr").output;
    expect(encodedSize(measured, output, 1)).toEqual({ width: 4096, height: 2048, layers: 1 });
  });

  it("with a face size, it is six faces of that size, not the panorama", () => {
    const output = resolve(
      { cubemap: "panorama", format: "bc6h", cubemapFaceSize: 512 },
      "exr",
    ).output;
    expect(encodedSize(measured, output, 1)).toEqual({ width: 512, height: 512, layers: 6 });
  });

  it("a large face size from a small panorama can still be refused as too large", () => {
    const output = resolve(
      {
        cubemap: "panorama",
        format: "astc_hdr_4x4",
        quality: "high",
        cubemapFaceSize: MAX_CUBEMAP_FACE_SIZE,
      },
      "exr",
    ).output;
    const result = checkCost(output, encodedSize({ width: 64, height: 32 }, output, 1));
    expect(result.ok).toBe(false);
  });

  it("keeps the source-size limit and resize cost for a resizing job", () => {
    const output = resolve({ cubemap: "panorama", maxSize: 1024, cubemapFaceSize: 256 }).output;
    const size = encodedSize({ width: 8000, height: 4000 }, output, 1);
    const withDecode = checkCost(output, size, { width: 8000, height: 4000, layers: 1 });
    const without = checkCost(output, size);
    expect(withDecode.ok && without.ok && withDecode.estimateMs > without.estimateMs).toBe(true);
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
