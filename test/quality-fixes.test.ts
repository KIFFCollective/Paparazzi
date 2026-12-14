import { describe, expect, it } from "vite-plus/test";
import { hasNegative, remapToSigned } from "../container/tools/alpha-pixels.ts";
import { type ScanCache, outputSteps } from "../server/services/plan/alpha.ts";
import { MAX_SCAN_PIXELS } from "../server/services/plan/limits.ts";
import { checkJobOutputs } from "../server/services/plan/cost.ts";
import { type OutputSpec } from "../server/services/plan/schema.ts";
import { resolveOutput } from "../server/services/plan/resolve.ts";
import { type Step } from "../server/services/plan/types.ts";
import { parseImageSize, planSteps } from "../server/services/plan/routing.ts";
import { sniffInput } from "../server/services/uploads/sniff.ts";
import { qualityWarning, signedHdrWarning } from "../server/services/plan/warnings.ts";

const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
const sniffed = sniffInput(PNG, "in.png", 1000);
if (!sniffed.ok) throw new Error(sniffed.reason);
const source = sniffed;

const job = (spec: OutputSpec) => ({ source, output: resolveOutput(spec, source, "o").output });

/** The steps of a job's outputs, against a scan that finds an opaque source. */
function run(specs: OutputSpec[]): Step[][] {
  const jobs = specs.map(job);
  const cache: ScanCache = new Map();
  return jobs.map((_, index) => {
    const info = { size: { width: 64, height: 64, layers: 1 } };
    const commands = outputSteps(jobs, index, info, cache);
    const steps: Step[] = [];
    let next = commands.next();
    while (!next.done) {
      steps.push(next.value);
      next = commands.next("zero=0 nonopaque=0 premultiplied=0");
    }
    return steps;
  });
}

const encodeOf = (steps: Step[]) =>
  steps
    .filter((step) => step.args.includes("--quality"))
    .at(-1)!
    .args.join(" ");

describe("signed formats", () => {
  it.each(["bc4s", "bc5s"])("%s encodes a copy remapped to -1..1", (format) => {
    const [steps] = run([{ format }]);
    expect(steps.some((step) => step.args.at(-1) === "--signed")).toBe(true);
    expect(encodeOf(steps)).toMatch(/^alpha_0_0\.dds .*--input-color-space linear/);
  });

  it("does not hand the remapped copy to an unsigned output", () => {
    const [signed, unsigned] = run([{ format: "bc5s" }, { format: "bc7" }]);
    expect(encodeOf(signed)).toMatch(/^alpha_0_0\.dds/);
    expect(encodeOf(unsigned)).toMatch(/^in\.png/);
    expect(signed.at(-1)).toEqual({ tool: "rm", args: ["-f", "alpha_0_0.dds"] });
  });

  it("shares one copy between signed outputs", () => {
    const [first, second] = run([{ format: "bc4s" }, { format: "bc5s" }]);
    expect(first.some((step) => step.tool === "rm")).toBe(false);
    expect(encodeOf(second)).toMatch(/^alpha_0_0\.dds/);
  });

  it("remaps a float source too", () => {
    const float = { ...source, kind: "ktx2" as const, dynamicRange: "hdr" as const };
    const output = resolveOutput({ format: "bc5s" }, float, "o").output;
    const info = { size: { width: 64, height: 64, layers: 1 } };
    const commands = outputSteps([{ source: float, output }], 0, info, new Map());
    const steps: Step[] = [];
    for (let next = commands.next(); !next.done;) {
      steps.push(next.value);
      next = commands.next("zero=0 nonopaque=0 premultiplied=0");
    }
    expect(steps.some((step) => step.args.at(-1) === "--signed")).toBe(true);
    expect(encodeOf(steps)).toMatch(/^alpha_0_0\.dds/);
  });

  it("ignores negative values under alpha 0", () => {
    const pixels = new Float32Array([-1, -1, 0, 0, 0.5, 0.5, 0, 1]);
    expect(hasNegative(new Uint8Array(pixels.buffer))).toBe(false);
  });

  it("refuses colorSpace srgb", () => {
    expect(() => job({ format: "bc5s", colorSpace: "srgb" })).toThrow(/signed/);
  });

  it("fails the job rather than skip the remap", () => {
    const side = Math.ceil(Math.sqrt(MAX_SCAN_PIXELS / 2));
    const items = [{ output: job({ format: "bc5s", mipmaps: false }).output, layers: 3 }];
    const check = checkJobOutputs("png", items, { width: side, height: side });
    expect(check).toMatchObject({ ok: false, message: expect.stringContaining("bc5s") });
  });

  it("maps red and green, and leaves blue and alpha", () => {
    const pixels = new Float32Array([0, 1, 1, 1, 0.5, 0.25, 0, 0]);
    remapToSigned(new Uint8Array(pixels.buffer));
    expect([...pixels]).toEqual([-1, 1, 1, 1, 0, -0.5, 0, 0]);
    expect(hasNegative(new Uint8Array(pixels.buffer))).toBe(true);
    expect(hasNegative(new Uint8Array(new Float32Array([0, 1, -1, 1]).buffer))).toBe(false);
  });
});

describe("resize cost", () => {
  it("counts the second resize only where colour under alpha 0 is kept", () => {
    const size = { width: 4096, height: 4096 };
    const estimate = (alpha?: "opaque") => {
      const output = job({ format: "rgba8unorm", maxSize: 1024, alpha }).output;
      const check = checkJobOutputs("png", [{ output, layers: 1 }], size);
      return check.ok ? check.estimateMs : 0;
    };
    expect(estimate() - estimate("opaque")).toBeGreaterThan(4000);
  });
});

describe("resize without alpha", () => {
  const size = parseImageSize("in.png: 4096x4096 uchar, 3 bands, srgb, pngload");
  const output = job({ format: "bc7", maxSize: 1024 }).output;

  it("is a plain vips resize", () => {
    expect(planSteps({ source, output }, { size })[0].tool).toBe("vips");
  });

  it("reads which images have no alpha", () => {
    expect(size.alpha).toBe(false);
    expect(parseImageSize("in.tif: 8x8 uchar, 4 bands, cmyk, tiffload").alpha).toBe(false);
    expect(parseImageSize("in.png: 8x8 uchar, 2 bands, b-w, pngload").alpha).toBeUndefined();
    expect(parseImageSize("JPEG XL image, 8x8, 8-bit RGB").alpha).toBeUndefined();
  });

  it("is not charged for keeping colour, which costs every frame", () => {
    const small = { width: 64, height: 64 };
    const resized = job({ format: "rgba8unorm", maxSize: 32 }).output;
    const cost = (alpha?: false) => {
      const check = checkJobOutputs("webp", [{ output: resized, layers: 256 }], {
        ...small,
        alpha,
      });
      return check.ok ? check.estimateMs : Number.NaN;
    };
    // 1.5 s for each of the 256 frames.
    expect(cost() - cost(false)).toBeGreaterThan(256 * 1500);
  });
});

describe("quality", () => {
  it.each(["bc1", "bc4", "bc5"])("high %s uses the encoder that has a quality level", (format) => {
    expect(planSteps(job({ format, quality: "high" }))[0].args).toContain(`amd_${format}`);
    expect(planSteps(job({ format }))[0].args).toContain(format);
  });

  it("warns only where the level changes nothing", () => {
    expect(qualityWarning("bc3", "high", "sdr")).toContain('quality "high" does nothing for bc3');
    expect(qualityWarning("bc1", "fast", "sdr")).toContain("bc1");
    expect(qualityWarning("rgba8unorm", "high", "uncompressed")).toBeDefined();
    expect(qualityWarning("bc1", "high", "sdr")).toBeUndefined();
    expect(qualityWarning("bc3", "normal", "sdr")).toBeUndefined();
    expect(qualityWarning("bc7", "fast", "sdr")).toBeUndefined();
  });

  it("warns about bc6hsf", () => {
    expect(signedHdrWarning("bc6hsf")).toContain("Use bc6h");
    expect(signedHdrWarning("bc6h")).toBeUndefined();
  });
});
