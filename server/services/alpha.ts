import { findFormat, storedChannels } from "./formats.ts";
import type { ResolvedOutput } from "./options.ts";
import { type PlanInfo, type PlanJob, type Step, inputFileName, planSteps } from "./routing.ts";

// Transparency. ctt turns the colour of fully transparent pixels black, and some formats
// have no alpha to write. So before encoding, the encoder's input is decoded to float and
// scanned (container/tools/scan-alpha.ts). The scan says whether to warn about lost alpha,
// and where there are pixels with alpha 0, the encoder reads the scanned copy instead,
// in which they have a tiny alpha. Every other input is encoded from its own file.

export const SCAN_ALPHA_SCRIPT = "/opt/paparazzi/tools/scan-alpha.ts";

export type AlphaReport = { hasTransparency: boolean };

/**
 * The commands for one output, in order. A generator, because the encode command depends
 * on what the scan prints: the caller runs each step and passes its stdout back in.
 * Returns what it found, for the warnings.
 */
export function* outputSteps(job: PlanJob, info: PlanInfo): Generator<Step, AlphaReport, string> {
  const steps = planSteps(job, info);
  // The first step that reads the pixels: ctt's encode (or cubemap projection), or basisu.
  const encodeAt = steps.findIndex(
    (step) => step.tool === "basisu" || (step.tool === "ctt" && step.args.includes("-o")),
  );
  for (const step of steps.slice(0, encodeAt)) yield step;

  let encode = steps[encodeAt];
  const report: AlphaReport = { hasTransparency: false };
  if (needsScan(job)) {
    // basisu takes EXR and Radiance only, which are never resized or flipped.
    const files =
      job.output.tool === "basisu"
        ? [inputFileName(job.source.kind)]
        : encode.args.slice(0, encode.args.indexOf("-o"));
    const scans = yield* scanFiles(files);
    report.hasTransparency = scans.some((scan) => scan.nonOpaque > 0);
    const keepColor =
      job.output.tool === "ctt" &&
      job.output.alpha !== "premultiplied" && // colour times alpha 0 is meant to be 0
      scans.some((scan) => scan.zero > 0) &&
      !scans.some((scan) => scan.premultiplied);
    if (keepColor) {
      const colorSpace = job.output.colorSpace ?? (yield* sourceColorSpace(files[0]));
      encode = encodeFromScans(encode, files.length, colorSpace);
    }
  }

  yield encode;
  for (const step of steps.slice(encodeAt + 1)) yield step;
  return report;
}

/** A swizzle copies channels as given, and some sources cannot hold alpha at all. */
function needsScan(job: PlanJob): boolean {
  const { kind } = job.source;
  return job.output.swizzle === undefined && kind !== "jpeg" && kind !== "radiance";
}

type Scan = { zero: number; nonOpaque: number; premultiplied: boolean };

const scanFileName = (index: number) => `alpha_${index}.dds`;

function* scanFiles(files: string[]): Generator<Step, Scan[], string> {
  const scans: Scan[] = [];
  for (const [index, file] of files.entries()) {
    const decoded = scanFileName(index);
    // "linear" and "opaque" keep ctt from converting anything: the values are copied.
    yield {
      tool: "ctt",
      args: [
        file,
        "-o",
        decoded,
        "-f",
        "rgba32float",
        "--input-color-space",
        "linear",
        "--input-alpha",
        "opaque",
      ],
    };
    scans.push(parseScan(yield { tool: "node", args: [SCAN_ALPHA_SCRIPT, decoded, file] }));
  }
  return scans;
}

export function parseScan(stdout: string): Scan {
  const match = stdout.match(/zero=(\d+) nonopaque=(\d+) premultiplied=([01])/);
  if (!match) throw new Error(`Could not read the alpha scan from "${stdout.trim()}".`);
  return { zero: Number(match[1]), nonOpaque: Number(match[2]), premultiplied: match[3] === "1" };
}

/**
 * The colour space ctt would read the source in. The float copy has lost it, so ask ctt:
 * an rgba8unorm file keeps the source's.
 */
function* sourceColorSpace(file: string): Generator<Step, "srgb" | "linear", string> {
  yield { tool: "ctt", args: [file, "-o", "space.dds", "-f", "rgba8unorm"] };
  const answer = yield { tool: "node", args: [SCAN_ALPHA_SCRIPT, "--color-space", "space.dds"] };
  return answer.trim() === "srgb" ? "srgb" : "linear";
}

/** The same encode command, reading the scanned copies with their tiny alpha. */
function encodeFromScans(encode: Step, count: number, colorSpace: string): Step {
  const copies = Array.from({ length: count }, (_, i) => scanFileName(i));
  const options = encode.args.slice(count);
  // An "opaque" output makes ctt black out transparent pixels again, and it writes no
  // different metadata, so it is left out here.
  const at = options.indexOf("--output-alpha");
  if (at >= 0 && options[at + 1] === "opaque") options.splice(at, 2);
  if (!options.includes("--input-color-space")) {
    options.push("--input-color-space", colorSpace);
  }
  options.push("--input-alpha", "straight");
  return { tool: encode.tool, args: [...copies, ...options] };
}

/** Formats with no alpha to write. bc1 has a 1 bit mode, but no encoder here uses it. */
export function dropsAlpha(formatId: string): boolean {
  const format = findFormat(formatId);
  if (!format) return false;
  return format.id === "bc1" || format.tool === "basisu" || storedChannels(format) < 4;
}

/** Whether the caller should be told that this output lost the source's alpha. */
export function losesAlpha(output: ResolvedOutput): boolean {
  // With "opaque" the caller has already said the alpha does not matter.
  return dropsAlpha(output.format) && output.alpha !== "opaque" && output.swizzle === undefined;
}
