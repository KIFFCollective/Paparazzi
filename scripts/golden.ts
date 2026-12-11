// The golden corpus: converts every case in scripts/golden-cases.ts with the converter
// image and compares the result with test/golden/manifest.json. Run it after any change
// to a tool version, the base image, the build flags or the argument builder.
//
//   docker build -t paparazzi-converter:dev container/
//   node scripts/golden.ts                  compare; exit code 1 on any difference
//   node scripts/golden.ts --update         accept the current outputs as the new golden
//   node scripts/golden.ts --cpus=0         pin the container to CPU 0 (determinism check)
//
// Tolerance: none. The texture data and the loader-visible header facts must be
// identical (scripts/golden-texture.ts says what is left out and why). docs/DECISIONS.md
// 2026-12-10 explains the choice and what to do when an upgrade fails this.
// Outputs stay in test/fixtures/work/golden/<case>/ for inspection.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveOutput } from "../server/services/options.ts";
import {
  frameProbeStep,
  inputFileName,
  outputFileName,
  parseFrameCount,
  planSteps,
} from "../server/services/routing.ts";
import { SNIFF_BYTES, sniffInput } from "../server/services/sniff.ts";
import { GOLDEN_CASES, type GoldenCase } from "./golden-cases.ts";
import { type Converter, withConverter } from "./golden-container.ts";
import { type TextureDigest, compareDigests, digestTexture } from "./golden-texture.ts";

const MANIFEST = resolve("test/golden/manifest.json");
const INPUTS = resolve("test/golden/inputs");

type Manifest = {
  /** The tool versions that made the golden outputs. Informational, never compared. */
  tools: string[];
  cases: Record<string, TextureDigest>;
};

const update = process.argv.includes("--update");
const cpus = process.argv.find((arg) => arg.startsWith("--cpus="))?.slice("--cpus=".length);

/** The same steps a job runs: sniff, resolve, plan, then each tool in order. */
function convert(converter: Converter, golden: GoldenCase): TextureDigest {
  const input = resolve(INPUTS, golden.input);
  const bytes = readFileSync(input);
  const sniffed = sniffInput(bytes.subarray(0, SNIFF_BYTES), golden.input, bytes.length);
  if (!sniffed.ok) throw new Error(sniffed.reason);
  const { output } = resolveOutput(golden.output, sniffed, "outputs.0");
  const job = { source: sniffed, output };

  const folder = converter.prepare(golden.name, { [inputFileName(sniffed.kind)]: input });
  const probe = frameProbeStep(job);
  const frameCount = probe
    ? parseFrameCount(converter.exec(golden.name, probe.tool, probe.args))
    : undefined;
  for (const step of planSteps(job, { frameCount })) {
    converter.exec(golden.name, step.tool, step.args);
  }
  return digestTexture(readFileSync(resolve(folder, outputFileName(output))));
}

function toolVersions(converter: Converter): string[] {
  converter.prepare("versions", {});
  const firstLine = (tool: string, flag: string) =>
    converter.exec("versions", tool, [flag]).split("\n")[0].trim();
  return [
    firstLine("ctt", "--version"),
    firstLine("basisu", "-version"),
    firstLine("vips", "--version"),
    firstLine("djxl", "--version"),
  ];
}

const expected: Manifest = update
  ? { tools: [], cases: {} }
  : (JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest);
const actual: Manifest = { tools: [], cases: {} };
const failures: string[] = [];

const work = resolve("test/fixtures/work/golden");
withConverter(work, cpus ? ["--cpuset-cpus", cpus] : [], (converter) => {
  actual.tools = toolVersions(converter);
  for (const golden of GOLDEN_CASES) {
    try {
      actual.cases[golden.name] = convert(converter, golden);
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr ?? String(error);
      failures.push(`${golden.name}: conversion failed: ${stderr.trim().slice(-300)}`);
      continue;
    }
    if (update) continue;
    const wanted = expected.cases[golden.name];
    const differences = wanted
      ? compareDigests(wanted, actual.cases[golden.name])
      : ["not in the manifest (run with --update)"];
    failures.push(...differences.map((difference) => `${golden.name}: ${difference}`));
  }
});

if (!update) {
  const names = new Set(GOLDEN_CASES.map((golden) => golden.name));
  for (const name of Object.keys(expected.cases)) {
    if (!names.has(name)) failures.push(`${name}: in the manifest but no longer a case`);
  }
  if (expected.tools.join() !== actual.tools.join()) {
    console.log(`Golden outputs were made by: ${expected.tools.join("; ")}`);
    console.log(`This image has:              ${actual.tools.join("; ")}`);
  }
}

for (const failure of failures) console.log(`FAIL ${failure}`);
console.log(`${GOLDEN_CASES.length} cases, ${failures.length} differences or errors.`);

if (update && failures.length === 0) {
  writeFileSync(MANIFEST, `${JSON.stringify(actual, null, 2)}\n`);
  console.log(`Wrote ${MANIFEST}`);
}
process.exit(failures.length === 0 ? 0 : 1);
