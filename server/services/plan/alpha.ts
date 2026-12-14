import { MAX_SCAN_PIXELS } from "./limits.ts";
import { findFormat, isSignedFormat, storedChannels } from "./formats.ts";
import type { ResolvedOutput } from "./resolve.ts";
import { type Size, keepsHiddenColor, preparedSize, wantsPrepare } from "./prepare.ts";
import {
  type MeasuredSize,
  type PlanJob,
  inputFileName,
  layersToEncode,
  planSteps,
} from "./routing.ts";
import { type Step } from "./types.ts";
import type { InputKind } from "../uploads/sniff.ts";

// Transparency. ctt turns the colour of fully transparent pixels black, and some formats
// have no alpha to write. So before encoding, the encoder's input is decoded to float and
// scanned (container/tools/scan-alpha.ts). The scan says whether to warn about lost alpha,
// and where there are pixels with alpha 0, the encoder reads the scanned copy instead,
// in which they have a tiny alpha. Every other input is encoded from its own file.
//
// Outputs that give the encoder the same pixels share one scan, and a copy is deleted
// after the last output that reads it.
//
// bc4s and bc5s use the same copy for another reason: an 8 bit source holds 0..1, and the
// signed formats are read as -1..1, so the copy is remapped and always encoded from.

export const SCAN_ALPHA_SCRIPT = "/opt/paparazzi/tools/scan-alpha.ts";

export type AlphaReport = {
  hasTransparency: boolean;
  /** The output needed a scan, but the pixels are over MAX_SCAN_PIXELS. */
  unchecked: boolean;
};

type Scan = { zero: number; nonOpaque: number; premultiplied: boolean };

/** What one scan of the job found, kept for the later outputs that share it. */
type Scanned = { scans: Scan[]; copies: string[]; colorSpace?: "srgb" | "linear" };

/** A job's finished scans, by scanKey. One empty map per job. */
export type ScanCache = Map<string, Scanned>;

/**
 * The commands for one output of a job, in order. A generator, because the encode command
 * depends on what the scan prints: the caller runs each step and passes its stdout back
 * in. Returns what it found, for the warnings.
 */
export function* outputSteps(
  jobs: PlanJob[],
  index: number,
  info: { frameCount?: number; size: MeasuredSize },
  cache: ScanCache,
  /** planScans() in the job's own order, where `jobs` is in another (sandbox.ts). */
  plannedScans?: ReadonlyMap<string, number>,
): Generator<Step, AlphaReport, string> {
  const job = jobs[index];
  const steps = planSteps(job, info);
  // The first step that reads the pixels: ctt's encode (or cubemap projection), or basisu.
  const encodeAt = steps.findIndex(
    (step) => step.tool === "basisu" || (step.tool === "ctt" && step.args.includes("-o")),
  );
  for (const step of steps.slice(0, encodeAt)) yield step;

  let encode = steps[encodeAt];
  const report: AlphaReport = { hasTransparency: false, unchecked: false };
  const items = jobs.map(({ source, output }) => ({
    output,
    layers: layersToEncode({ source, output }, info.size.layers, info.frameCount),
  }));
  const key = scanKey(job.output);
  const planned = (plannedScans ?? planScans(job.source.kind, items, info.size)).has(key);
  report.unchecked = needsScan(job.source.kind, job.output) && !planned;
  // The scan itself leaves a source that already holds negative values as it is.
  const remap = isSignedFormat(job.output.format);
  // The cost check refuses such a job first (cost.ts); never write unremapped values.
  if (remap && !planned) throw new Error(`Too many pixels to remap for ${job.output.format}.`);

  if (needsScan(job.source.kind, job.output) && planned) {
    // basisu takes EXR and Radiance only, which are never resized or flipped.
    const files =
      job.output.tool === "basisu"
        ? [inputFileName(job.source.kind)]
        : encode.args.slice(0, encode.args.indexOf("-o"));
    let scanned = cache.get(key);
    if (!scanned) {
      scanned = yield* scanFiles(files, index, remap);
      cache.set(key, scanned);
    }
    const { scans, copies } = scanned;
    report.hasTransparency = scans.some((scan) => scan.nonOpaque > 0);
    // A premultiplied source holds black under alpha 0 already, and must not be weighted
    // by its alpha a second time.
    const hasColorToKeep =
      scans.some((scan) => scan.zero > 0) && !scans.some((scan) => scan.premultiplied);
    if (remap) {
      const premultiplied = scans.some((scan) => scan.premultiplied);
      encode = encodeFromCopies(encode, copies, "linear", premultiplied);
    } else if (hasColorToKeep && mayKeepColor(job.output)) {
      const colorSpace =
        job.output.colorSpace ?? (scanned.colorSpace ??= yield* sourceColorSpace(files[0]));
      encode = encodeFromCopies(encode, copies, colorSpace);
    }
    yield encode;
    const neededAgain = jobs
      .slice(index + 1)
      .some(
        ({ output }) =>
          scanKey(output) === key &&
          (isSignedFormat(output.format) || (hasColorToKeep && mayKeepColor(output))),
      );
    if (!neededAgain && copies.length > 0) {
      yield { tool: "rm", args: ["-f", ...copies.splice(0)] };
    }
  } else {
    yield encode;
  }

  for (const step of steps.slice(encodeAt + 1)) yield step;
  return report;
}

/**
 * "opaque" and "premultiplied" outputs have their colour multiplied by alpha, so black
 * under alpha 0 is what was asked for. basisu formats have no alpha to weight by.
 */
function mayKeepColor(output: ResolvedOutput): boolean {
  const { tool, alpha } = output;
  return tool === "ctt" && alpha !== "opaque" && alpha !== "premultiplied";
}

/**
 * Whether the scan can change anything about this output. A swizzle copies channels as
 * given, and some sources cannot hold alpha at all.
 */
function needsScan(kind: InputKind, output: ResolvedOutput): boolean {
  if (isSignedFormat(output.format)) return true;
  if (output.swizzle !== undefined || kind === "jpeg" || kind === "radiance") return false;
  return mayKeepColor(output) || losesAlpha(output);
}

/** Outputs with the same key give the encoder the same pixels. */
export function scanKey(output: ResolvedOutput): string {
  const { maxSize, width, height, fit, powerOfTwo, powerOfTwoMethod, flipY, frames } = output;
  // Resizing is done in linear light unless the output is read as linear.
  const linear = wantsPrepare(output) && output.colorSpace === "linear";
  // A resize keeps or drops the colour under alpha 0, depending on the output.
  const hidden = wantsPrepare(output) && keepsHiddenColor(output);
  const fields = [maxSize, width, height, fit, powerOfTwo, powerOfTwoMethod, flipY, frames];
  // Signed outputs encode a remapped copy, which no other output may read.
  fields.push(linear, hidden, isSignedFormat(output.format));
  return JSON.stringify(fields);
}

/**
 * The scans a job makes, by scanKey, with the pixels each decodes. In job order until
 * MAX_SCAN_PIXELS in all, which bounds what the float copies can take on disk (a long
 * animation would otherwise fill it). The cost estimate counts the same list.
 */
export function planScans(
  kind: InputKind,
  items: ReadonlyArray<{ output: ResolvedOutput; layers: number }>,
  measured: Size,
): Map<string, number> {
  const scans = new Map<string, number>();
  let total = 0;
  for (const { output, layers } of items) {
    const key = scanKey(output);
    if (scans.has(key) || !needsScan(kind, output)) continue;
    const size = preparedSize(measured, output);
    const pixels = size.width * size.height * layers;
    if (total + pixels > MAX_SCAN_PIXELS) continue;
    total += pixels;
    scans.set(key, pixels);
  }
  return scans;
}

/** Decodes each file to a float copy and scans it, which also nudges its zero alphas. */
function* scanFiles(
  files: string[],
  index: number,
  remap: boolean,
): Generator<Step, Scanned, string> {
  const scans: Scan[] = [];
  const copies: string[] = [];
  for (const [i, file] of files.entries()) {
    const copy = `alpha_${index}_${i}.dds`;
    // "linear" and "opaque" keep ctt from converting anything: the values are copied.
    const args = [file, "-o", copy, "-f", "rgba32float"];
    args.push("--input-color-space", "linear", "--input-alpha", "opaque");
    yield { tool: "ctt", args };
    const scanArgs = [SCAN_ALPHA_SCRIPT, copy, file, ...(remap ? ["--signed"] : [])];
    scans.push(parseScan(yield { tool: "node", args: scanArgs }));
    copies.push(copy);
  }
  return { scans, copies };
}

function parseScan(stdout: string): Scan {
  const match = stdout.match(/zero=(\d+) nonopaque=(\d+) premultiplied=([01])/);
  if (!match) throw new Error(`Could not read the alpha scan from "${stdout.trim()}".`);
  return { zero: Number(match[1]), nonOpaque: Number(match[2]), premultiplied: match[3] === "1" };
}

/**
 * The colour space ctt would read the source in. The float copy has lost it, so ask ctt:
 * an rgba8unorm file of the encoder's first input keeps the source's.
 */
function* sourceColorSpace(file: string): Generator<Step, "srgb" | "linear", string> {
  yield { tool: "ctt", args: [file, "-o", "space.dds", "-f", "rgba8unorm"] };
  const answer = yield { tool: "node", args: [SCAN_ALPHA_SCRIPT, "--color-space", "space.dds"] };
  yield { tool: "rm", args: ["-f", "space.dds"] };
  return answer.trim() === "srgb" ? "srgb" : "linear";
}

/** The same encode command, reading the scanned copies with their tiny alpha. */
function encodeFromCopies(
  encode: Step,
  copies: string[],
  colorSpace: string,
  premultiplied = false,
): Step {
  const options = encode.args.slice(copies.length);
  if (!options.includes("--input-color-space")) {
    options.push("--input-color-space", colorSpace);
  }
  options.push("--input-alpha", premultiplied ? "premultiplied" : "straight");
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
