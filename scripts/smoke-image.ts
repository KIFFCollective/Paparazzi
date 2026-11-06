// Runs every M0 preset's planned steps against the converter image with plain Docker,
// without Void or Cloudflare. One container per case (like one sandbox per job), one
// `docker exec` per step, the same argument arrays the sandbox would get.
//
// Exists because Void's local container development does not run on Windows (it needs
// WSL), so this is how the tool chains and timings are checked locally.
// Manual script, never run in CI:
//   node scripts/fetch-fixtures.ts
//   node scripts/smoke-image.ts [quality...]      e.g. fast normal high

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  type Preset,
  type Quality,
  inputFileName,
  outputFileName,
  parseFrameCount,
  planSteps,
  probeStep,
} from "../server/services/steps.ts";

const IMAGE = "paparazzi-converter:dev";
const qualities = (process.argv.length > 2 ? process.argv.slice(2) : ["normal"]) as Quality[];

const CASES: Array<{ preset: Preset; fixture: string }> = [
  { preset: "png-bc7-dds", fixture: "brick_2k.png" },
  { preset: "png-bc7-dds", fixture: "brick_4k.png" },
  { preset: "png-astc6x6-ktx2", fixture: "brick_2k.png" },
  { preset: "normal-bc5-dds", fixture: "brick_normal_2k.png" },
  { preset: "exr-bc6h-dds", fixture: "sky_2k.exr" },
  { preset: "exr-astchdr4x4-ktx2", fixture: "sky_2k.exr" },
  { preset: "exr-astchdr6x6-ktx2", fixture: "sky_2k.exr" },
  { preset: "equirect-bc6h-cubemap-dds", fixture: "sky_2k.exr" },
  { preset: "equirect-astchdr6x6-cubemap-ktx2", fixture: "sky_1k.exr" },
  { preset: "webp-anim-bc7-array-dds", fixture: "anim.webp" },
  { preset: "jxl-bc7-dds", fixture: "brick_2k.jxl" },
];

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function runCase(preset: Preset, fixture: string, quality: Quality): string {
  const work = resolve("test/fixtures/work", `${preset}-${quality}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  copyFileSync(resolve("test/fixtures", fixture), resolve(work, inputFileName(preset)));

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

    const probe = probeStep(preset);
    const frameCount = probe ? parseFrameCount(exec(probe.tool, probe.args), 256) : undefined;
    for (const step of planSteps(preset, quality, { frameCount })) {
      exec(step.tool, step.args);
    }
    const kib = Math.round(statSync(resolve(work, outputFileName(preset))).size / 1024);
    return `ok ${kib} KiB | ${timings.join(" ")}`;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? String(error);
    return `FAILED | ${timings.join(" ")} | ${stderr.trim().split("\n").slice(-3).join(" / ")}`;
  } finally {
    docker(["rm", "-f", container]);
  }
}

console.log("quality | preset | fixture | result | step ms");
for (const quality of qualities) {
  for (const { preset, fixture } of CASES) {
    console.log(`${quality} | ${preset} | ${fixture} | ${runCase(preset, fixture, quality)}`);
  }
}
