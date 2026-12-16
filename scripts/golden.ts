// The golden corpus: converts every case in scripts/golden-cases.ts with the converter
// image and compares the result with test/golden/manifest.json. Run it after any change
// to a tool version, the base image, the build flags or the argument builder.
//
//   docker build -t paparazzi-converter:dev container/
//   node scripts/golden.ts                  compare; exit code 1 on any difference
//   node scripts/golden.ts --update         accept the current outputs as the new golden
//   node scripts/golden.ts --add-variant    record this CPU's differing outputs as variants
//   node scripts/golden.ts --cpus=0         pin the container to CPU 0 (determinism check)
//
// Tolerance: none. The texture data and the loader-visible header facts must be
// identical (scripts/golden-texture.ts says what is left out and why). docs/DECISIONS.md
// 2026-12-10 explains the choice and what to do when an upgrade fails this.
//
// CPU variants: ctt picks SIMD code paths at run time, so a few outputs made on an AVX2
// CPU differ from those made on an AVX-512 one, always the same way on each. A case
// passes when its data exactly matches the golden data or one recorded variant.
// --update starts again from this machine and drops all variants; --add-variant keeps
// the golden data and adds this CPU's differing data, and only with the same tool
// versions and the same headers. docs/DECISIONS.md 2026-12-11 has the measurements.
//
// Unstable cases (UNSTABLE_FORMATS in scripts/golden-cases.ts): ctt's ETC1 encoder reads
// memory it never set, so now and then a run writes a few different blocks. A compare run
// converts such a case up to 3 times and passes on the first run whose data is already
// known; a real change differs every time and still fails. --update and --add-variant
// convert it 5 times and keep the most common data, so a stray run is never recorded.
// Outputs stay in test/fixtures/work/golden/<case>/ for inspection.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { outputSteps } from "../server/services/plan/alpha.ts";
import { resolveOutput } from "../server/services/plan/resolve.ts";
import {
  frameProbeStep,
  inputFileName,
  measureStep,
  outputFileName,
  parseFrameCount,
  parseImageSize,
} from "../server/services/plan/routing.ts";
import { SNIFF_BYTES, sniffInput } from "../server/services/uploads/sniff.ts";
import { GOLDEN_CASES, type GoldenCase, isUnstable } from "./golden-cases.ts";
import { PIXEL_CHECKS } from "./golden-transparent.ts";
import { type Converter, withConverter } from "./golden-container.ts";
import {
  type GoldenEntry,
  type TextureDigest,
  compareWithVariants,
  digestTexture,
  isNewData,
  mostCommon,
} from "./golden-texture.ts";

const MANIFEST = resolve("test/golden/manifest.json");
const INPUTS = resolve("test/golden/inputs");

type Manifest = {
  /**
   * The tool versions that made the golden outputs. Not compared on a normal run;
   * --add-variant refuses to run when they differ.
   */
  tools: string[];
  /** The CPU model that made the golden outputs. Informational. */
  cpu?: string;
  cases: Record<string, GoldenEntry>;
};

const update = process.argv.includes("--update");
const addVariant = process.argv.includes("--add-variant");
if (update && addVariant) throw new Error("Use --update or --add-variant, not both.");
const cpus = process.argv.find((arg) => arg.startsWith("--cpus="))?.slice("--cpus=".length);

/**
 * The same steps a job runs: sniff, resolve, plan, then each tool in order. `run` names a
 * repeat of an unstable case, which gets its own folder so every output stays.
 */
function convert(converter: Converter, golden: GoldenCase, run = 1): TextureDigest {
  const name = run === 1 ? golden.name : `${golden.name}-run${run}`;
  const input = resolve(INPUTS, golden.input);
  const bytes = readFileSync(input);
  const sniffed = sniffInput(bytes.subarray(0, SNIFF_BYTES), golden.input, bytes.length);
  if (!sniffed.ok) throw new Error(sniffed.reason);
  const { output } = resolveOutput(golden.output, sniffed, "outputs.0");
  const job = { source: sniffed, output };

  const folder = converter.prepare(name, { [inputFileName(sniffed.kind)]: input });
  const probe = frameProbeStep(job);
  const frameCount = probe
    ? parseFrameCount(converter.exec(name, probe.tool, probe.args))
    : undefined;
  const size = parseImageSize(
    converter.exec(name, measureStep(sniffed.kind).tool, measureStep(sniffed.kind).args),
  );
  const commands = outputSteps([job], 0, { frameCount, size }, new Map());
  let next = commands.next();
  while (!next.done) {
    next = commands.next(converter.exec(name, next.value.tool, next.value.args));
  }
  PIXEL_CHECKS[golden.name]?.(readFileSync(resolve(folder, outputFileName(output))));
  return digestTexture(readFileSync(resolve(folder, outputFileName(output))));
}

/** How often a compare run converts an unstable case before it reports a difference. */
const UNSTABLE_COMPARE_RUNS = 3;
/** How often --update and --add-variant convert an unstable case to pick its data. */
const UNSTABLE_RECORD_RUNS = 5;

/**
 * Converts an unstable case more than once (see the top of this file). Returns the
 * digest to compare or record, and how many runs it took.
 */
function convertUnstable(
  converter: Converter,
  golden: GoldenCase,
  wanted: GoldenEntry | undefined,
): { digest: TextureDigest; runs: number } {
  const recording = update || addVariant || !wanted;
  if (!recording) {
    let runs = 1;
    let digest = convert(converter, golden, runs);
    while (isNewData(wanted, digest) && runs < UNSTABLE_COMPARE_RUNS) {
      runs += 1;
      digest = convert(converter, golden, runs);
    }
    return { digest, runs };
  }
  const digests = Array.from({ length: UNSTABLE_RECORD_RUNS }, (_, i) =>
    convert(converter, golden, i + 1),
  );
  return { digest: mostCommon(digests), runs: UNSTABLE_RECORD_RUNS };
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

/** The CPU model as the container sees it, to label the outputs it made. */
function cpuModel(converter: Converter): string {
  converter.prepare("cpu", {});
  const cpuinfo = converter.exec("cpu", "cat", ["/proc/cpuinfo"]);
  return /^model name\s*:\s*(.+)$/m.exec(cpuinfo)?.[1].trim() ?? "unknown CPU";
}

/** Adds this CPU's data to each case where it is new. Returns the names it changed. */
function recordVariants(expected: Manifest, actual: Manifest): string[] {
  const added: string[] = [];
  for (const [name, digest] of Object.entries(actual.cases)) {
    const wanted = expected.cases[name];
    if (!wanted || !isNewData(wanted, digest)) continue;
    wanted.variants = [...(wanted.variants ?? []), { cpu: actual.cpu ?? "", data: digest.data }];
    added.push(name);
  }
  return added;
}

const expected: Manifest = update
  ? { tools: [], cases: {} }
  : (JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest);
const actual: Manifest = { tools: [], cpu: "", cases: {} };
const failures: string[] = [];
/** Cases that passed by matching a recorded CPU variant, not the golden data. */
const viaVariant: string[] = [];

const work = resolve("test/fixtures/work/golden");
withConverter(work, cpus ? ["--cpuset-cpus", cpus] : [], (converter) => {
  actual.tools = toolVersions(converter);
  actual.cpu = cpuModel(converter);
  console.log(`CPU: ${actual.cpu}`);
  for (const golden of GOLDEN_CASES) {
    try {
      if (isUnstable(golden)) {
        const { digest, runs } = convertUnstable(converter, golden, expected.cases[golden.name]);
        if (runs > 1) console.log(`${golden.name}: unstable case, converted ${runs} times`);
        actual.cases[golden.name] = digest;
      } else {
        actual.cases[golden.name] = convert(converter, golden);
      }
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr ?? String(error);
      failures.push(`${golden.name}: conversion failed: ${stderr.trim().slice(-300)}`);
      continue;
    }
    if (update) continue;
    const wanted = expected.cases[golden.name];
    if (!wanted) {
      failures.push(`${golden.name}: not in the manifest (run with --update)`);
      continue;
    }
    const digest = actual.cases[golden.name];
    // A variant may differ in texture data only; a changed header is never a CPU effect.
    const differences = addVariant
      ? compareWithVariants({ ...wanted, data: digest.data }, digest)
      : compareWithVariants(wanted, digest);
    if (!addVariant && differences.length === 0 && digest.data.join() !== wanted.data.join()) {
      viaVariant.push(golden.name);
    }
    failures.push(...differences.map((difference) => `${golden.name}: ${difference}`));
  }
});

if (addVariant && expected.tools.join() !== actual.tools.join()) {
  failures.push("tool versions differ from the golden outputs: a variant needs the same tools");
}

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

if (viaVariant.length > 0) {
  console.log(`Matched a recorded CPU variant: ${viaVariant.join(", ")}`);
}
for (const failure of failures) console.log(`FAIL ${failure}`);
console.log(`${GOLDEN_CASES.length} cases, ${failures.length} differences or errors.`);

if (update && failures.length === 0) {
  writeFileSync(MANIFEST, `${JSON.stringify(actual, null, 2)}\n`);
  console.log(`Wrote ${MANIFEST}. Any CPU variants were dropped; record them again.`);
}
if (addVariant && failures.length === 0) {
  const added = recordVariants(expected, actual);
  writeFileSync(MANIFEST, `${JSON.stringify(expected, null, 2)}\n`);
  console.log(`Added variants from ${actual.cpu} for ${added.length} case(s): ${added.join(", ")}`);
}
process.exit(failures.length === 0 ? 0 : 1);
