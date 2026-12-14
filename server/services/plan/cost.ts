import { planScans, scanKey } from "./alpha.ts";
import { CUBEMAP_FACES, MAX_CUBEMAP_FACE_SIZE, MAX_JOB_OUTPUT_BYTES } from "./limits.ts";
import { bytesPerPixel, isSignedFormat } from "./formats.ts";
import type { Quality } from "./schema.ts";
import type { ResolvedOutput } from "./options.ts";
import { QUALITIES } from "./schema.ts";
import {
  type PrepareOptions,
  type Size,
  mayHideColor,
  preparedSize,
  resizeSizes,
  sourceSizeProblem,
  targetSizeProblem,
  wantsPrepare,
} from "./prepare.ts";
import { PREVIEW_TIMEOUT_MS } from "./preview-plan.ts";
import type { InputKind } from "../uploads/sniff.ts";

// The cost check (docs/SPEC.md 8): before encoding, estimate how long the encoder will
// take from the input's pixel count, and fail the job at once if it clearly cannot
// finish in time. The estimate is pixels times a per-megapixel cost measured on
// Cloudflare `standard-4` sandboxes (scripts/bench-production.ts, SPEC 3.4).
//
// The check runs inside the job, after the measuring step reads the input's size,
// because the Worker does not know an image's dimensions at submit (DECISIONS
// 2026-11-07). Plain functions with no I/O, unit tested in test/cost.test.ts.

/**
 * Encoder time a job may plan for. The job budget is 13 minutes (run-job.ts); the rest
 * covers the sandbox start, moving files in and out (about 17 s per 150 MiB each way on
 * Cloudflare, M1a probe run) and decoding.
 *
 * Tradeoff, flagged: one fixed allowance instead of an estimate of transfer time from
 * the file sizes. Simple, and the transfer of a 1 GiB input still fits in the 3 minutes
 * left over, but it can let through a job that then times out during the copy-out.
 */
export const ENCODE_TIME_LIMIT_MS = 10 * 60 * 1000;

/** Groups of formats whose encoders cost about the same per pixel. */
export type CostGroup =
  | "ctt_bc_simple" // bc1 to bc5s
  | "ctt_bc7"
  | "ctt_bc6h"
  | "ctt_etc"
  | "ctt_astc"
  | "ctt_uncompressed"
  | "basisu_astc_hdr_4x4"
  | "basisu_astc_hdr_6x6"
  | "basisu_uastc_hdr_6x6";

export function costGroup(output: Pick<ResolvedOutput, "tool" | "format">): CostGroup {
  const { tool, format } = output;
  if (tool === "basisu") {
    switch (format) {
      case "astc_hdr_4x4":
        return "basisu_astc_hdr_4x4";
      case "astc_hdr_6x6":
        return "basisu_astc_hdr_6x6";
      case "uastc_hdr_6x6":
        return "basisu_uastc_hdr_6x6";
      default:
        throw new Error(`${format} is not a basisu format.`);
    }
  }
  if (format === "bc7") return "ctt_bc7";
  if (format.startsWith("bc6h")) return "ctt_bc6h";
  if (/^bc[1-5]s?$/.test(format)) return "ctt_bc_simple";
  if (format.startsWith("etc") || format.startsWith("eac")) return "ctt_etc";
  if (format.startsWith("astc_")) return "ctt_astc";
  return "ctt_uncompressed";
}

/**
 * Encoder milliseconds per megapixel of input (all layers, mip chain included), on a
 * Cloudflare `standard-4` sandbox, measured 2026-11-07 with scripts/bench-production.ts
 * on 4k and 8k inputs (sky EXR 4096x2048 and 8192x4096, brick PNG 4096x4096). Cost per
 * megapixel was about the same at both sizes, so a linear model holds. Each figure is
 * the slowest measured case in its group plus about 10%, so the check errs towards
 * letting a job run. Raw numbers are in SPEC 3.4.
 */
export const MS_PER_MEGAPIXEL: Record<CostGroup, Record<Quality, number>> = {
  // bc1 measured; bc2 to bc5 use the same simple encoders.
  // High uses the AMD encoder for bc1, bc4 and bc5 (routing.ts): at most 100 ms per
  // megapixel on 4 cores of a Ryzen 7 9800X3D (bc1, 2026-12-13), taken 2.5 times.
  ctt_bc_simple: { fast: 100, normal: 100, high: 300 },
  ctt_bc7: { fast: 170, normal: 120, high: 220 },
  ctt_bc6h: { fast: 260, normal: 350, high: 700 },
  // etc2_rgba measured; etcpak ignores the quality level.
  ctt_etc: { fast: 110, normal: 110, high: 110 },
  // astc_4x4, 6x6 and 12x12 measured; 4x4 is the slowest at every level.
  ctt_astc: { fast: 250, normal: 500, high: 1500 },
  // rgba8unorm, rgba16float and rgba32float measured; wider formats are slower (205 ms
  // for rgba32float). ctt ignores the quality level here.
  ctt_uncompressed: { fast: 230, normal: 230, high: 230 },
  basisu_astc_hdr_4x4: { fast: 860, normal: 2600, high: 11400 },
  // -hdr_6x6_level barely changes the time (SPEC 3.4); the numbers are noise around 1.7 s.
  basisu_astc_hdr_6x6: { fast: 2000, normal: 2100, high: 2100 },
  basisu_uastc_hdr_6x6: { fast: 1900, normal: 1900, high: 2200 },
};

/**
 * Milliseconds per megapixel of source for decoding it and resizing it with libvips
 * (the prepare step). Measured 2026-12-11 in the converter image on a Ryzen 7 9800X3D,
 * `vips thumbnail --linear` to 1024x1024, three runs each: PNG 48 to 90 (the 8k and 2k
 * brick), WebP 18, and AVIF about 310 for a 1 MP photo (`vips copy` to PNG, then the
 * resize; part of that is the fixed start-up of two processes). Enlarging 512 to 8192 took
 * 58 per output megapixel. Production CPUs run these tools about 2.5 times slower than
 * this machine (SPEC 3.4), and the AVIF figure is the highest, so the constant is
 * 310 x 2.5 rounded up. It errs towards refusing; replace it with a production figure
 * after the first M4 production smoke run (docs/TODO.md).
 */
export const DECODE_RESIZE_MS_PER_MEGAPIXEL = 800;

/**
 * The extra time of a resize that keeps the colour under alpha 0 (container/tools/
 * thumbnail.ts), which runs about a dozen programs and resizes twice. Measured 2026-12-13
 * in the converter image on a Ryzen 7 9800X3D, each taken 2.5 times for production and
 * rounded up:
 * - per resize, whatever the size: 0.6 s against 0.05 s for plain vips (64x64);
 * - per megapixel going in and again coming out, on 4 cores: at most 92 ms (8192x8192,
 *   up and down, 16 bit).
 * Both count for every frame of an animation.
 */
export const KEEP_COLOR_MS_PER_RESIZE = 1500;
export const KEEP_COLOR_MS_PER_MEGAPIXEL = 250;

/** The extra time of those resizes for one output; 0 when its resizes are plain ones. */
function keepColorMs(
  source: InputKind,
  output: ResolvedOutput,
  measured: Size & { alpha?: false },
  layers: number,
): number {
  if (!mayHideColor(source, output, measured)) return 0;
  let ms = 0;
  for (const { from, to } of resizeSizes(measured, output)) {
    const megapixels = (from.width * from.height + to.width * to.height) / 1_000_000;
    ms += KEEP_COLOR_MS_PER_RESIZE + megapixels * KEEP_COLOR_MS_PER_MEGAPIXEL;
  }
  return Math.round(ms * layers);
}

/**
 * Milliseconds per megapixel to project a panorama onto float faces. ctt writes them as
 * rgba32float, which the measurements above put at 205 ms per megapixel (rounded up to
 * 230, the uncompressed group). Counted on top of the encode, which sees the same pixels.
 */
export const CUBEMAP_PROJECTION_MS_PER_MEGAPIXEL = MS_PER_MEGAPIXEL.ctt_uncompressed.normal;

/**
 * Milliseconds per megapixel to look for transparency (alpha.ts): decoding to float, the
 * scan, the colour space probe and the slower encode from the float copy. Measured
 * 2026-12-13 in the converter image on a Ryzen 7 9800X3D, a half transparent 4096x4096
 * PNG: at most about 155 ms together, taken 2.5 times for production and rounded up.
 */
export const SCAN_MS_PER_MEGAPIXEL = 400;

/**
 * Milliseconds per MiB of texture for the .lzma wrapper (`xz --format=lzma -6`, one
 * thread). Measured 2026-12-12 in the converter image on a Ryzen 7 9800X3D: 4096x4096
 * BC7 DDS files (16 MiB) took 4.9 to 5.7 s, so at most 357 ms per MiB, taken 2.5 times for
 * production and rounded up. Production `standard-4` then measured 535 to 653 ms per MiB on
 * 16 to 85 MiB BC7 files (docs/TODO.md), so this has room.
 */
export const LZMA_MS_PER_MEBIBYTE = 900;

/**
 * Milliseconds to copy one MiB of a result out of the sandbox into R2: about 17 s per
 * 150 MiB on Cloudflare (M1a probe run), rounded up.
 */
export const COPY_OUT_MS_PER_MEBIBYTE = 120;

/**
 * The fixed part of a preview: a few tools started one after another, and basisu decoding a
 * KTX2 of up to 2048 pixels. An estimate on the safe side, not measured on production: the
 * one figure behind it is about 8 s on a desktop for a 4096 BC7 texture, four times that
 * many pixels (DECISIONS 2026-12-13).
 */
export const PREVIEW_BASE_MS = 10_000;

/**
 * The most the preview of the first output can take. Where the texture is not decoded, the
 * image given to the encoder is read again, so it grows with that image. A preview is
 * stopped after PREVIEW_TIMEOUT_MS, so that is the ceiling.
 */
export function previewCostMs(
  output: Pick<ResolvedOutput, keyof PrepareOptions>,
  measured: Size,
  layers: number,
): number {
  const { width, height } = preparedSize(measured, output);
  const megapixels = (width * height * layers) / 1_000_000;
  return Math.min(
    PREVIEW_TIMEOUT_MS,
    Math.round(PREVIEW_BASE_MS + megapixels * DECODE_RESIZE_MS_PER_MEGAPIXEL),
  );
}

/** A full mip chain adds at most a third to the base level. */
const MIP_CHAIN_FACTOR = 4 / 3;

/**
 * The most MiB the written texture can hold: every level at the format's full size, before
 * any supercompression or LZMA.
 */
function textureMebibytes(
  output: Pick<ResolvedOutput, "format"> & Partial<Pick<ResolvedOutput, "mipmaps">>,
  size: InputSize,
): number {
  const pixels = size.width * size.height * size.layers * (output.mipmaps ? MIP_CHAIN_FACTOR : 1);
  return (pixels * bytesPerPixel(output.format)) / (1024 * 1024);
}

export type InputSize = { width: number; height: number; layers: number };

/**
 * The edge of the faces ctt projects a panorama onto: the size asked for, else a quarter of
 * the width of the image it is given, rounded down (ctt 0.6.1: 1023 wide gives 255, 3 gives 1).
 */
export function cubemapFaceEdge(
  measured: Size,
  output: Pick<ResolvedOutput, keyof PrepareOptions | "cubemapFaceSize">,
): number {
  return (
    output.cubemapFaceSize ?? Math.max(1, Math.floor(preparedSize(measured, output).width / 4))
  );
}

/**
 * What the encoder is given, for the cost: the prepared image and its layers, or, for a
 * panorama cubemap, the six faces ctt makes from it, which may hold far more or far fewer
 * pixels than the panorama itself (a 65536x1 strip becomes six 16384x16384 faces).
 */
export function encodedSize(
  measured: Size,
  output: Pick<ResolvedOutput, keyof PrepareOptions | "cubemap" | "cubemapFaceSize">,
  layers: number,
): InputSize {
  if (output.cubemap === "panorama") {
    const edge = cubemapFaceEdge(measured, output);
    return { width: edge, height: edge, layers: CUBEMAP_FACES };
  }
  return { ...preparedSize(measured, output), layers };
}

/** The fields of an output that decide how long a job takes. */
export type CostedOutput = Pick<ResolvedOutput, "tool" | "format" | "quality"> &
  Partial<Pick<ResolvedOutput, "cubemap" | "cubemapFaceSize" | "compression" | "mipmaps">>;

export function estimateEncodeMs(
  output: CostedOutput,
  size: InputSize,
  decoded?: InputSize,
): number {
  const megapixels = (size.width * size.height * size.layers) / 1_000_000;
  const encodeMs = megapixels * MS_PER_MEGAPIXEL[costGroup(output)][output.quality];
  // A job that resizes also decodes and resamples the source, whatever size it ends at.
  const sourceMegapixels = decoded
    ? (decoded.width * decoded.height * decoded.layers) / 1_000_000
    : 0;
  // A panorama is projected onto six float faces before encoding.
  const projectionMs =
    output.cubemap === "panorama" ? megapixels * CUBEMAP_PROJECTION_MS_PER_MEGAPIXEL : 0;
  const wrapMs =
    output.compression === "lzma" ? textureMebibytes(output, size) * LZMA_MS_PER_MEBIBYTE : 0;
  return Math.round(
    encodeMs + projectionMs + wrapMs + sourceMegapixels * DECODE_RESIZE_MS_PER_MEGAPIXEL,
  );
}

export type CostCheck = { ok: true; estimateMs: number } | { ok: false; message: string };

/** Fails the job early when the encoder clearly cannot finish inside the limit. */
export function checkCost(output: CostedOutput, size: InputSize, decoded?: InputSize): CostCheck {
  const estimateMs = estimateEncodeMs(output, size, decoded);
  if (estimateMs <= ENCODE_TIME_LIMIT_MS) return { ok: true, estimateMs };

  // Tell the caller what would fit, so an agent can correct the request itself.
  const fitting = QUALITIES.filter(
    (quality) => estimateEncodeMs({ ...output, quality }, size, decoded) <= ENCODE_TIME_LIMIT_MS,
  );
  const layers = size.layers > 1 ? ` x ${size.layers} layers` : "";
  const resizing = decoded
    ? ` (including decoding and resizing the ${decoded.width}x${decoded.height} source)`
    : "";
  const wrapping = output.compression === "lzma" ? " with LZMA compression" : "";
  const advice =
    fitting.length > 0
      ? `quality ${fitting.map((quality) => `"${quality}"`).join(" or ")} would fit`
      : "use a smaller image or a faster format";
  return {
    ok: false,
    message:
      `Too large to convert in time: ${size.width}x${size.height}${layers} to ` +
      `${output.format} at quality "${output.quality}"${wrapping} needs about ` +
      `${minutes(estimateMs)} of work${resizing}, and the limit is ` +
      `${minutes(ENCODE_TIME_LIMIT_MS)}; ${advice}.`,
  };
}

/**
 * The limits and the cost for a whole job, from the measured source, before any decoding.
 * A job that resizes, or projects a panorama, decodes the whole source, so the source
 * limit and the decode cost apply to it (a small file can hold a huge image); the cost
 * then uses the size the encoder is given.
 */
export function checkJobSize(output: ResolvedOutput, measured: Size, layers: number): CostCheck {
  const decoding = wantsPrepare(output) || output.cubemap === "panorama";
  if (decoding) {
    // The prepared size is limited only when a prepare option changed it: an unresized
    // panorama is limited by the source limit and the cost alone, as before.
    const problem =
      sourceSizeProblem(measured, layers) ??
      (wantsPrepare(output) ? targetSizeProblem(preparedSize(measured, output)) : undefined);
    if (problem) return { ok: false, message: problem };
  }
  // The request's schema caps an explicit face size; the default one depends on the image.
  if (output.cubemap === "panorama") {
    const edge = cubemapFaceEdge(measured, output);
    if (edge > MAX_CUBEMAP_FACE_SIZE) {
      return {
        ok: false,
        message:
          `The panorama would make cubemap faces of ${edge}x${edge} (a quarter of its width), ` +
          `over the limit of ${MAX_CUBEMAP_FACE_SIZE}. Set cubemapFaceSize, or shrink the ` +
          "panorama with maxSize (PNG, JPEG, TIFF, GIF, WebP, AVIF and JPEG XL sources).",
      };
    }
  }
  const decoded = { width: measured.width, height: measured.height, layers };
  return checkCost(output, encodedSize(measured, output, layers), decoding ? decoded : undefined);
}

/**
 * The check for a whole job: each output's own limits, then all of them together, since
 * one sandbox encodes them one after another within one time budget. `layers` differs
 * between outputs when only some take the first frame of an animation.
 *
 * The scans for transparency are counted once for the outputs that share one.
 *
 * With several outputs the job writes several times the bytes, so their total size is
 * limited and the time to copy them out is counted too. One output keeps the fixed
 * allowance described at ENCODE_TIME_LIMIT_MS.
 */
export function checkJobOutputs(
  source: InputKind,
  items: ReadonlyArray<{ output: ResolvedOutput; layers: number }>,
  measured: Size & { alpha?: false },
): CostCheck {
  const several = items.length > 1;
  let estimateMs = 0;
  let mebibytes = 0;
  for (const [index, { output, layers }] of items.entries()) {
    const check = checkJobSize(output, measured, layers);
    if (!check.ok) {
      const label = several ? `Output ${index} (${output.format}): ` : "";
      return { ok: false, message: label + check.message };
    }
    estimateMs += check.estimateMs + keepColorMs(source, output, measured, layers);
    mebibytes += textureMebibytes(output, encodedSize(measured, output, layers));
  }
  let scanPixels = 0;
  const scans = planScans(source, items, measured);
  for (const pixels of scans.values()) scanPixels += pixels;
  // Other outputs can go without their scan; a signed one cannot be remapped without it.
  const unmapped = items.find(
    ({ output }) => isSignedFormat(output.format) && !scans.has(scanKey(output)),
  );
  if (unmapped) {
    return {
      ok: false,
      message:
        `Too many pixels for ${unmapped.output.format}: it decodes the source to float to store ` +
        "it as -1..1. Use a smaller image, fewer frames, or split the outputs over several jobs.",
    };
  }
  estimateMs += Math.round((scanPixels / 1_000_000) * SCAN_MS_PER_MEGAPIXEL);
  if (!several) {
    if (estimateMs <= ENCODE_TIME_LIMIT_MS) return { ok: true, estimateMs };
    return {
      ok: false,
      message:
        `Too large to convert in time: encoding, resizing and checking the source for ` +
        `transparency need about ${minutes(estimateMs)} of work, and the limit is ` +
        `${minutes(ENCODE_TIME_LIMIT_MS)}; use a smaller image or a faster format.`,
    };
  }

  const sizeProblem = resultSizeProblem(Math.ceil(mebibytes * 1024 * 1024));
  if (sizeProblem) return { ok: false, message: sizeProblem };
  estimateMs += Math.round(mebibytes * COPY_OUT_MS_PER_MEBIBYTE);
  if (estimateMs <= ENCODE_TIME_LIMIT_MS) return { ok: true, estimateMs };
  return {
    ok: false,
    message:
      `Too large to convert in time: the ${items.length} outputs together need about ` +
      `${minutes(estimateMs)} of work, copying them out included, and the limit is ` +
      `${minutes(ENCODE_TIME_LIMIT_MS)}; split them over several jobs.`,
  };
}

/** Why a job's files are too big together, or undefined while they are within the limit. */
export function resultSizeProblem(totalBytes: number): string | undefined {
  if (totalBytes <= MAX_JOB_OUTPUT_BYTES) return undefined;
  return (
    `The results would be ${totalBytes} bytes together, over the ` +
    `${MAX_JOB_OUTPUT_BYTES} byte limit for one job.`
  );
}

function minutes(ms: number): string {
  const value = Math.ceil(ms / 60_000);
  return value === 1 ? "1 minute" : `${value} minutes`;
}
