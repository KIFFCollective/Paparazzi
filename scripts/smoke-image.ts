// Runs every smoke case (scripts/cases.ts) against the converter image with plain
// Docker, without Void or Cloudflare. Each case goes through the real sniffer, option
// resolver and routing function, then one container per case (like one sandbox per
// job) and one `docker exec` per step, with the same argument arrays the sandbox gets.
//
// Exists because Void's local container development does not run on Windows (it needs
// WSL), so this is how the tool chains and timings are checked locally.
// Manual script, never run in CI:
//   node scripts/fetch-fixtures.ts
//   node scripts/smoke-image.ts [quality...]      e.g. fast normal high

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type Quality } from "../server/services/plan/schema.ts";
import { type ResolvedOutput, resolveOutputs } from "../server/services/plan/resolve.ts";
import {
  frameProbeStep,
  inputFileName,
  measureOutputStep,
  measureStep,
  outputFileName,
  parseFrameCount,
  type PlanInfo,
  type PlanJob,
  parseImageSize,
  planSteps,
  textureFileName,
} from "../server/services/plan/routing.ts";
import {
  PREVIEW_FILE,
  needsWrittenSize,
  previewAttempts,
} from "../server/services/plan/preview-plan.ts";
import { SNIFF_BYTES, sniffInput } from "../server/services/uploads/sniff.ts";
import { CASES, type SmokeCase } from "./cases.ts";

const IMAGE = "paparazzi-converter:dev";

const qualities = (process.argv.length > 2 ? process.argv.slice(2) : ["normal"]) as Quality[];

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function stepArguments(step: { tool: string; args: string[] }): [string, string[]] {
  return [step.tool, step.args];
}

/** Offset of the first texel in a DDS file with a DX10 header (4 + 124 + 20). */
const DDS_DATA_OFFSET = 148;
const TEXEL_X = 64;
const TEXEL_Y = 64;
const TEXEL_TOLERANCE = 2;

/** The source's texel, swizzled here, against the same texel of the uncompressed output. */
function checkSwizzledTexel(
  exec: (tool: string, args: string[]) => string,
  swizzle: string,
  work: string,
  output: ResolvedOutput,
): string | undefined {
  // The file the encoder read: the resized one when the job resized.
  const encoderInput = output.maxSize !== undefined ? "resized_0.png" : "in.png";
  const source = exec("vips", ["getpoint", encoderInput, `${TEXEL_X}`, `${TEXEL_Y}`])
    .trim()
    .split(/\s+/)
    .map(Number);
  // A source without alpha has an opaque one.
  const channels: Record<string, number> = {
    r: source[0],
    g: source[1],
    b: source[2],
    a: source[3] ?? 255,
    "0": 0,
    "1": 255,
  };
  const expected = swizzle.split("").map((character) => channels[character]);

  const dds = readFileSync(resolve(work, textureFileName(output)));
  const width = dds.readUInt32LE(16);
  const offset = DDS_DATA_OFFSET + (TEXEL_Y * width + TEXEL_X) * 4;
  const actual = [...dds.subarray(offset, offset + 4)];
  const matches = expected.every((value, i) => Math.abs(value - actual[i]) <= TEXEL_TOLERANCE);
  return matches
    ? undefined
    : `WRONG TEXEL swizzle ${swizzle}: got ${actual.join(",")}, wanted ${expected.join(",")}`;
}

/** The file one output makes in a container and folder of its own. */
function makeAlone(job: PlanJob, work: string, fixture: string, info: PlanInfo): Buffer {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  copyFileSync(fixture, resolve(work, inputFileName(job.source.kind)));
  const container = docker(["run", "-d", "--rm", "-v", `${work}:/workspace`, IMAGE]).trim();
  try {
    for (const step of planSteps(job, info)) {
      docker(["exec", "-w", "/workspace", container, step.tool, ...step.args]);
    }
    return readFileSync(resolve(work, outputFileName(job.output)));
  } finally {
    docker(["rm", "-f", container]);
  }
}

function runCase(smoke: SmokeCase, quality: Quality): string {
  const fixture = resolve("test/fixtures", smoke.fixture);
  const bytes = readFileSync(fixture);
  const sniffed = sniffInput(bytes.subarray(0, SNIFF_BYTES), smoke.fixture, bytes.length);
  if (!sniffed.ok) return `REJECTED | ${sniffed.reason}`;
  const specs = [smoke.output, ...(smoke.moreOutputs ?? [])].map((spec) => ({ ...spec, quality }));
  const [output, ...more] = resolveOutputs(specs, sniffed).outputs;
  const job = { source: sniffed, output };

  const work = resolve("test/fixtures/work", `${smoke.name}-${quality}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  copyFileSync(fixture, resolve(work, inputFileName(sniffed.kind)));

  const container = docker(["run", "-d", "--rm", "-v", `${work}:/workspace`, IMAGE]).trim();
  const timings: string[] = [];
  try {
    const exec = (tool: string, args: string[]): string => {
      const started = Date.now();
      try {
        return docker(["exec", "-w", "/workspace", container, tool, ...args]);
      } finally {
        timings.push(`${tool}:${Date.now() - started}`);
      }
    };

    const probe = frameProbeStep(job);
    const frameCount = probe ? parseFrameCount(exec(probe.tool, probe.args)) : undefined;
    const size = parseImageSize(exec(...stepArguments(measureStep(sniffed.kind))));
    for (const step of planSteps(job, { frameCount, size })) {
      exec(step.tool, step.args);
    }
    // The preview is made right after the first output, as in a sandbox. The first way
    // planned must work: falling back would hide a decoder that stopped reading a format.
    const written = needsWrittenSize(output)
      ? parseImageSize(exec(...stepArguments(measureOutputStep(output))))
      : undefined;
    const [preview] = previewAttempts(job, { frameCount, size }, written);
    for (const step of preview.steps) exec(step.tool, step.args);
    const shown = exec("vipsheader", [PREVIEW_FILE]).match(/(\d+)x(\d+)/);
    if (!shown || Math.max(Number(shown[1]), Number(shown[2])) > 256) {
      return `WRONG PREVIEW ${shown?.[0] ?? "missing"}`;
    }
    copyFileSync(resolve(work, PREVIEW_FILE), resolve(work, `${preview.of}.webp`));
    if (smoke.expectPixel) {
      const { x, y, min, max } = smoke.expectPixel;
      const value = Number(
        exec("vips", ["getpoint", "resized_0.png", `${x}`, `${y}`])
          .trim()
          .split(/\s+/)[0],
      );
      if (!(value >= min && value <= max)) {
        return `WRONG PIXEL at ${x},${y}: ${value}, wanted ${min} to ${max}`;
      }
    }
    if (smoke.expectSwizzledTexel) {
      const problem = checkSwizzledTexel(exec, output.swizzle ?? "", work, output);
      if (problem) return problem;
    }
    if (smoke.expectSize) {
      const written = parseImageSize(exec(...stepArguments(measureOutputStep(output))));
      const wanted = smoke.expectSize;
      if (written.width !== wanted.width || written.height !== wanted.height) {
        return `WRONG SIZE ${written.width}x${written.height}, wanted ${wanted.width}x${wanted.height}`;
      }
    }
    if (output.compression === "lzma") {
      const wrapped = outputFileName(output);
      const texture = readFileSync(resolve(work, textureFileName(output)));
      exec("cp", [wrapped, "check.lzma"]);
      exec("xz", ["--format=lzma", "--decompress", "check.lzma"]);
      if (!texture.equals(readFileSync(resolve(work, "check")))) return "WRONG LZMA round trip";
    }
    // The further outputs run after the first in the same container, as in a sandbox. Each
    // file is set aside as soon as it is written, which is when the Worker stores it.
    const outputs = [output, ...more];
    const stored = outputs.map((_, i) => resolve(work, `stored_${i}`));
    copyFileSync(resolve(work, outputFileName(output)), stored[0]);
    for (const [i, extra] of more.entries()) {
      for (const step of planSteps({ source: sniffed, output: extra }, { frameCount, size })) {
        exec(step.tool, step.args);
      }
      copyFileSync(resolve(work, outputFileName(extra)), stored[i + 1]);
    }
    // Outputs can share a name (out.dds, out.ktx2), so each stored file must be exactly
    // what that output makes on its own: not the one before it, and not a mix of both.
    if (more.length > 0) {
      for (const [i, each] of outputs.entries()) {
        const job = { source: sniffed, output: each };
        const alone = makeAlone(job, `${work}-alone-${i}`, fixture, { frameCount, size });
        if (!readFileSync(stored[i]).equals(alone)) {
          return `WRONG FILE for output ${i} (${each.format}): differs from the same output made alone`;
        }
      }
    }
    const kib = stored.map((file) => Math.round(statSync(file).size / 1024)).join(" + ");
    return `ok ${kib} KiB | preview ${preview.of} ${shown[0]} | ${timings.join(" ")}`;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? String(error);
    const lastLines = stderr.trim().split("\n").slice(-3).join(" / ");
    return `FAILED | ${timings.join(" ")} | ${lastLines}`;
  } finally {
    docker(["rm", "-f", container]);
  }
}

console.log("quality | case | fixture | result | step ms");
for (const quality of qualities) {
  for (const smoke of CASES) {
    console.log(`${quality} | ${smoke.name} | ${smoke.fixture} | ${runCase(smoke, quality)}`);
  }
}
