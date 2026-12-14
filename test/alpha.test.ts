import { describe, expect, it } from "vite-plus/test";
import { TINY_ALPHA, isPremultiplied, nudgeZeroAlpha } from "../container/tools/alpha-pixels.ts";
import {
  type ScanCache,
  dropsAlpha,
  losesAlpha,
  outputSteps,
} from "../server/services/plan/alpha.ts";
import { FORMATS } from "../server/services/plan/formats.ts";
import { type OutputSpec } from "../server/services/plan/schema.ts";
import { resolveOutput } from "../server/services/plan/options.ts";
import type { Step } from "../server/services/plan/types.ts";
import { sniffInput } from "../server/services/uploads/sniff.ts";

const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
const sniffed = sniffInput(PNG, "in.png", 1000);
if (!sniffed.ok) throw new Error(sniffed.reason);
const source = sniffed;

const SIZE = { width: 64, height: 64, layers: 1 };

/** Runs a job's plans against a pretend scan, and returns the commands and findings. */
function planJob(specs: OutputSpec[], scan: string, size = SIZE) {
  const jobs = specs.map((spec) => ({ source, output: resolveOutput(spec, source, "o").output }));
  const cache: ScanCache = new Map();
  return jobs.map((job, index) => {
    const commands = outputSteps(jobs, index, { size }, cache);
    const steps: Step[] = [];
    let next = commands.next();
    while (!next.done) {
      steps.push(next.value);
      const isColorSpace = next.value.args.includes("--color-space");
      next = commands.next(isColorSpace ? "srgb\n" : scan);
    }
    const encode = steps.filter((step) => step.args.includes("--quality")).at(-1)!.args;
    return { steps, encode, report: next.value, output: job.output };
  });
}

const plan = (spec: OutputSpec, scan: string) => planJob([spec], scan)[0];
const scansIn = (steps: Step[]) => steps.filter((step) => step.args.includes("rgba32float"));
const removals = (steps: Step[]) => steps.filter((step) => step.tool === "rm");

const ZEROS = "zero=4 nonopaque=4 premultiplied=0";
const TRANSLUCENT = "zero=0 nonopaque=4 premultiplied=0";
const OPAQUE = "zero=0 nonopaque=0 premultiplied=0";

describe("colour under alpha 0", () => {
  it("encodes from the scanned copy when there are transparent pixels", () => {
    const { encode } = plan({ format: "bc7" }, ZEROS);
    expect(encode[0]).toBe("alpha_0_0.dds");
    expect(encode.join(" ")).toContain("--input-color-space srgb --input-alpha straight");
  });

  it("encodes from the source when there are none", () => {
    for (const scan of [OPAQUE, TRANSLUCENT]) {
      expect(plan({ format: "bc7" }, scan).encode[0]).toBe("in.png");
    }
  });

  it("keeps a requested colour space", () => {
    const { encode } = plan({ format: "bc7", colorSpace: "linear" }, ZEROS);
    expect(encode.join(" ")).toContain("--input-color-space linear");
  });

  it("encodes an opaque output from the source, so ctt still multiplies by alpha", () => {
    const { encode } = plan({ format: "bc7", alpha: "opaque" }, ZEROS);
    expect(encode[0]).toBe("in.png");
    expect(encode.join(" ")).toContain("--output-alpha opaque");
  });

  it("leaves premultiplied output and premultiplied sources alone", () => {
    expect(plan({ format: "bc7", alpha: "premultiplied" }, ZEROS).encode[0]).toBe("in.png");
    const premultiplied = "zero=4 nonopaque=4 premultiplied=1";
    expect(plan({ format: "bc7" }, premultiplied).encode[0]).toBe("in.png");
  });

  it("nudges only the zero alphas", () => {
    const pixels = new Float32Array([1, 0.5, 0, 0, 1, 1, 1, 0.5, 1, 1, 1, 1]);
    expect(nudgeZeroAlpha(new Uint8Array(pixels.buffer))).toEqual({ zero: 1, nonOpaque: 2 });
    expect([...pixels]).toEqual([1, 0.5, 0, Math.fround(TINY_ALPHA), 1, 1, 1, 0.5, 1, 1, 1, 1]);
  });

  it("reads the premultiplied flag of a DDS", () => {
    const header = Buffer.alloc(148);
    header.write("DDS ", 0, "latin1");
    header.write("DX10", 84, "latin1");
    expect(isPremultiplied(header)).toBe(false);
    header.writeUInt32LE(2, 144);
    expect(isPremultiplied(header)).toBe(true);
  });
});

describe("sharing and bounding the scan", () => {
  it("scans once for outputs of the same pixels, and deletes the copy after the last", () => {
    const [first, second] = planJob([{ format: "bc7" }, { format: "bc3" }], ZEROS);
    expect(scansIn(first.steps)).toHaveLength(1);
    expect(scansIn(second.steps)).toHaveLength(0);
    expect(second.encode[0]).toBe("alpha_0_0.dds");
    expect(removals(first.steps).flatMap((step) => step.args)).not.toContain("alpha_0_0.dds");
    expect(second.steps.at(-1)?.args).toEqual(["-f", "alpha_0_0.dds"]);
  });

  it("scans again for other pixels, and drops an unused copy at once", () => {
    const [first, second] = planJob([{ format: "bc7" }, { format: "bc7", flipY: true }], OPAQUE);
    expect(scansIn(second.steps)).toHaveLength(1);
    expect(removals(first.steps)).toHaveLength(1);
  });

  it("does not scan past the limit, and says so", () => {
    const huge = { width: 16384, height: 16384, layers: 2 }; // 537 million pixels
    const [result] = planJob([{ format: "bc7" }], ZEROS, huge);
    expect(scansIn(result.steps)).toHaveLength(0);
    expect(result.report.unchecked).toBe(true);
  });
});

describe("lost alpha", () => {
  it("covers bc1 and every format without an alpha channel", () => {
    expect(FORMATS.map((format) => format.id).filter(dropsAlpha)).toEqual([
      "bc1",
      "bc4",
      "bc4s",
      "bc5",
      "bc5s",
      "bc6h",
      "bc6hsf",
      "etc1",
      "etc2_rgb",
      "eac_r",
      "eac_rg",
      "r8unorm",
      "rg8unorm",
      "r16unorm",
      "r16float",
      "rg16float",
      "rg11b10ufloat",
      "rgb9e5ufloat",
      "astc_hdr_4x4",
      "astc_hdr_6x6",
      "uastc_hdr_6x6",
    ]);
  });

  it("is reported for a translucent source, unless the caller declared it opaque", () => {
    const bc1 = plan({ format: "bc1" }, TRANSLUCENT);
    expect(bc1.report.hasTransparency).toBe(true);
    expect(losesAlpha(bc1.output)).toBe(true);
    expect(plan({ format: "bc1" }, OPAQUE).report.hasTransparency).toBe(false);
    expect(losesAlpha(plan({ format: "bc1", alpha: "opaque" }, ZEROS).output)).toBe(false);
  });
});
