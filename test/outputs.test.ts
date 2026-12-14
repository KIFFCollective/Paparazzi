import { describe, expect, it } from "vite-plus/test";
import { resultKey } from "../server/services/results/retention.ts";
import { MAX_JOB_OUTPUT_BYTES } from "../server/services/plan/limits.ts";
import {
  COPY_OUT_MS_PER_MEBIBYTE,
  SCAN_MS_PER_MEGAPIXEL,
  checkJobOutputs,
  checkJobSize,
  resultSizeProblem,
} from "../server/services/plan/cost.ts";
import { ENCODE_TIME_LIMIT_MS } from "../server/services/plan/limits.ts";
import { type OutputSpec } from "../server/services/plan/schema.ts";
import { type SourceInfo, resolveOutputs } from "../server/services/plan/resolve.ts";
import { outputFileName } from "../server/services/plan/routing.ts";
import type { InputKind } from "../server/services/uploads/sniff.ts";

// Several outputs in one job (M5 slice 2): the phone file, the cap, the summed cost and
// where each file is stored.

function source(kind: InputKind): SourceInfo {
  const dynamicRange = kind === "exr" || kind === "radiance" ? "hdr" : "sdr";
  return { kind, dynamicRange, mayBeAnimated: false };
}

function formats(specs: OutputSpec[], kind: InputKind = "png") {
  return resolveOutputs(specs, source(kind)).outputs.map((output) => output.format);
}

describe("web-ktx2 phone file", () => {
  it("adds ASTC 4x4 after the desktop file, with the preset's settings", () => {
    const { outputs, notes } = resolveOutputs([{ preset: "web-ktx2" }], source("png"));
    expect(outputs.map((output) => output.format)).toEqual(["bc7", "astc_4x4"]);
    expect(outputs[1]).toMatchObject({
      container: "ktx2",
      supercompression: "zstd",
      mipmaps: true,
      maxSize: 2048,
      flipY: false,
    });
    expect(notes).toContain("Preset web-ktx2: astc_4x4 is also written, for phones.");
  });

  it("never wraps the phone file in LZMA", () => {
    const { outputs, notes } = resolveOutputs(
      [{ preset: "web-ktx2", compression: "lzma" }],
      source("png"),
    );
    expect(outputs.map((output) => output.compression)).toEqual(["lzma", undefined]);
    expect(outputs.map(outputFileName)).toEqual(["out.ktx2.lzma", "out.ktx2"]);
    expect(notes.join(" ")).toContain("not LZMA compressed");
  });

  it("follows the usage", () => {
    expect(formats([{ preset: "web-ktx2", usage: "normal" }])).toEqual(["bc5", "astc_4x4"]);
    expect(formats([{ preset: "web-ktx2", usage: "mask" }])).toEqual(["bc4", "astc_4x4"]);
  });

  it("writes one file when the caller names a format, a layout or DDS", () => {
    expect(formats([{ preset: "web-ktx2", format: "bc7" }])).toEqual(["bc7"]);
    expect(formats([{ preset: "web-ktx2", usage: "normal", normalLayout: "bc3nm" }])).toEqual([
      "bc3",
    ]);
    expect(formats([{ preset: "web-ktx2", container: "dds" }])).toEqual(["bc7"]);
    expect(formats([{ preset: "unity" }])).toEqual(["bc7"]);
  });

  it("says there is none for HDR", () => {
    const { outputs, notes } = resolveOutputs([{ preset: "web-ktx2" }], source("exr"));
    expect(outputs.map((output) => output.format)).toEqual(["bc6h"]);
    expect(notes.join(" ")).toContain("no phone format for HDR");
  });
});

describe("several outputs", () => {
  it("keeps the request's order and labels notes by output", () => {
    const { outputs, notes } = resolveOutputs(
      [{ format: "bc1" }, { format: "astc_6x6" }],
      source("png"),
    );
    expect(outputs.map((output) => output.format)).toEqual(["bc1", "astc_6x6"]);
    expect(notes).toEqual([expect.stringMatching(/^outputs\.1: astc_6x6/)]);
  });

  it("names the output an error is about", () => {
    expect(() => resolveOutputs([{}, { format: "nope" }], source("png"))).toThrow("Unknown format");
  });

  it("counts phone files against the cap", () => {
    const web: OutputSpec = { preset: "web-ktx2" };
    expect(formats([web, web])).toHaveLength(4);
    expect(() => formats([web, web, {}])).toThrow("at most 4");
  });

  it("stores every file under the job's prefix, apart from each other", () => {
    expect(resultKey("j", 0, "out.dds")).toBe("jobs/j/out.dds");
    expect(resultKey("j", 2, "out.dds")).toBe("jobs/j/2/out.dds");
  });

  it("limits the bytes of all files together", () => {
    expect(resultSizeProblem(MAX_JOB_OUTPUT_BYTES)).toBeUndefined();
    expect(resultSizeProblem(MAX_JOB_OUTPUT_BYTES + 1)).toContain("together");

    // Four 8192x8192 rgba32float files with mipmaps are about 5.3 GiB.
    const [output] = resolveOutputs([{ format: "rgba32float" }], source("png")).outputs;
    const item = { output, layers: 1 };
    const check = checkJobOutputs("png", [item, item, item, item], { width: 8192, height: 8192 });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.message).toContain("byte limit for one job");
  });

  it("adds up the outputs' time", () => {
    const measured = { width: 4096, height: 4096 };
    const [output] = resolveOutputs([{ format: "bc7" }], source("png")).outputs;
    const one = checkJobSize(output, measured, 1);
    const two = checkJobOutputs(
      "png",
      [
        { output, layers: 1 },
        { output, layers: 1 },
      ],
      measured,
    );
    // Each 4096x4096 BC7 file with mipmaps is at most 21.33 MiB to copy out.
    const copyOut = Math.round(2 * (64 / 3) * COPY_OUT_MS_PER_MEBIBYTE);
    // The two outputs share one scan for transparency.
    const scan = Math.round((4096 * 4096 * SCAN_MS_PER_MEGAPIXEL) / 1_000_000);
    expect(one.ok && two.ok && two.estimateMs).toBe(one.ok && 2 * one.estimateMs + copyOut + scan);
  });

  it("refuses outputs that fit one at a time but not together", () => {
    const measured = { width: 8192, height: 8192 };
    const [output] = resolveOutputs(
      [{ format: "astc_4x4", quality: "high", mipmaps: false }],
      source("png"),
    ).outputs;
    const one = checkJobSize(output, measured, 3);
    expect(one.ok && one.estimateMs <= ENCODE_TIME_LIMIT_MS).toBe(true);
    const item = { output, layers: 3 };
    const all = checkJobOutputs("png", [item, item, item], measured);
    expect(all.ok).toBe(false);
    if (!all.ok) expect(all.message).toContain("3 outputs together");
  });
});
