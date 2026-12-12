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
import { type Quality, resolveOutput } from "../server/services/options.ts";
import {
  frameProbeStep,
  inputFileName,
  measureOutputStep,
  measureStep,
  outputFileName,
  parseFrameCount,
  parseImageSize,
  planSteps,
} from "../server/services/routing.ts";
import { SNIFF_BYTES, sniffInput } from "../server/services/sniff.ts";
import { CASES, type SmokeCase } from "./cases.ts";

const IMAGE = "paparazzi-converter:dev";

const qualities = (process.argv.length > 2 ? process.argv.slice(2) : ["normal"]) as Quality[];

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function stepArguments(step: { tool: string; args: string[] }): [string, string[]] {
  return [step.tool, step.args];
}

function runCase(smoke: SmokeCase, quality: Quality): string {
  const fixture = resolve("test/fixtures", smoke.fixture);
  const bytes = readFileSync(fixture);
  const sniffed = sniffInput(bytes.subarray(0, SNIFF_BYTES), smoke.fixture, bytes.length);
  if (!sniffed.ok) return `REJECTED | ${sniffed.reason}`;
  const { output } = resolveOutput({ ...smoke.output, quality }, sniffed, "outputs.0");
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
    if (smoke.expectSize) {
      const written = parseImageSize(exec(...stepArguments(measureOutputStep(output))));
      const wanted = smoke.expectSize;
      if (written.width !== wanted.width || written.height !== wanted.height) {
        return `WRONG SIZE ${written.width}x${written.height}, wanted ${wanted.width}x${wanted.height}`;
      }
    }
    const kib = Math.round(statSync(resolve(work, outputFileName(output))).size / 1024);
    return `ok ${kib} KiB | ${timings.join(" ")}`;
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
