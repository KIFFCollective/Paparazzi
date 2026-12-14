import { CUBEMAP_FACES } from "./constants.ts";
import type { CubemapLayout, MipFilter, Quality, ResolvedOutput, SourceInfo } from "./options.ts";
import { MAX_FRAMES } from "./options.ts";
import { type Size, mayHideColor, prepareFileSteps, wantsPrepare } from "./prepare.ts";
import type { InputKind } from "./sniff.ts";

// Turns a resolved job into the commands to run inside the sandbox: the routing table
// in docs/SPEC.md 3.3 as code. Plain functions with no I/O, unit tested against every
// row of the table (test/routing.test.ts).
//
// Every command is an argument array, never a shell string (AGENTS.md).

export type StepTool =
  | "ctt"
  | "basisu"
  | "vips"
  | "vipsheader"
  | "djxl"
  | "jxlinfo"
  | "node"
  | "xz"
  | "rm";

export type Step = { tool: StepTool; args: string[] };

/** Our cubemap splitter, copied into the image from container/tools/. */
export const SPLIT_CUBEMAP_SCRIPT = "/opt/paparazzi/tools/split-cubemap-dds.ts";

export type PlanJob = { source: SourceInfo; output: ResolvedOutput };

/**
 * Facts learned inside the sandbox before planning: the frame count of a GIF or WebP,
 * and the input's size, which the prepare step needs to work out its target sizes.
 */
export type PlanInfo = { frameCount?: number; size?: Size & Pick<MeasuredSize, "alpha"> };

const EXTENSION: Record<InputKind, string> = {
  png: "png",
  jpeg: "jpg",
  tiff: "tif",
  bmp: "bmp",
  gif: "gif",
  webp: "webp",
  avif: "avif",
  jxl: "jxl",
  exr: "exr",
  radiance: "hdr",
  dds: "dds",
  ktx2: "ktx2",
};

/** The input's name inside the sandbox. Tools pick their decoder from the extension. */
export function inputFileName(kind: InputKind): string {
  return `in.${EXTENSION[kind]}`;
}

/** The texture the encoder writes. */
export function textureFileName(output: ResolvedOutput): string {
  return `out.${output.container}`;
}

/** The file the job hands back: the texture, or the .lzma around it. */
export function outputFileName(output: ResolvedOutput): string {
  const texture = textureFileName(output);
  return output.compression === "lzma" ? `${texture}.lzma` : texture;
}

/** The probe to run first, when the plan depends on how many frames the input has. */
export function frameProbeStep(job: Pick<PlanJob, "source">): Step | undefined {
  if (!job.source.mayBeAnimated) return undefined;
  return { tool: "vipsheader", args: ["-f", "n-pages", inputFileName(job.source.kind)] };
}

/** Parses `vipsheader -f n-pages` output. Rejects anything that is not a sane count. */
export function parseFrameCount(stdout: string): number {
  const count = Number.parseInt(stdout.trim(), 10);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Could not read the frame count from "${stdout.trim()}".`);
  }
  if (count > MAX_FRAMES) {
    throw new Error(`The animation has ${count} frames; the limit is ${MAX_FRAMES}.`);
  }
  return count;
}

/** Our header reader for the kinds libvips will not read, copied into the image. */
export const IMAGE_SIZE_SCRIPT = "/opt/paparazzi/tools/image-size.ts";

/**
 * The step that reads the input's dimensions, for the cost check (SPEC 8). It only reads
 * headers. Each tool prints a line containing "WxH": vipsheader for the formats libvips
 * trusts, jxlinfo for JPEG XL, and our own reader for the rest.
 */
export function measureStep(kind: InputKind): Step {
  const input = inputFileName(kind);
  switch (kind) {
    case "png":
    case "jpeg":
    case "tiff":
    case "gif":
    case "webp":
    case "avif":
      // For an animation this is the size of one frame.
      return { tool: "vipsheader", args: [input] };
    case "jxl":
      return { tool: "jxlinfo", args: [input] };
    case "bmp":
    case "exr":
    case "radiance":
    case "dds":
    case "ktx2":
      return { tool: "node", args: [IMAGE_SIZE_SCRIPT, kind, input] };
  }
}

/**
 * Reads the written file's own header. The input's size is not always the output's: a
 * cubemap face is smaller than the layout it was cut from.
 */
export function measureOutputStep(output: ResolvedOutput): Step {
  return { tool: "node", args: [IMAGE_SIZE_SCRIPT, output.container, textureFileName(output)] };
}

export type MeasuredSize = {
  width: number;
  height: number;
  layers: number;
  /** false when the measuring step shows there is no alpha channel; absent when unsure. */
  alpha?: false;
};

/** Parses the measuring step's output: the first "WxH", and `layers=N` if present. */
export function parseImageSize(stdout: string): MeasuredSize {
  const size = stdout.match(/(\d+)x(\d+)/);
  if (!size) {
    throw new Error(`Could not read the image size from "${stdout.trim().slice(0, 200)}".`);
  }
  const width = Number(size[1]);
  const height = Number(size[2]);
  if (width < 1 || height < 1) {
    throw new Error(`The image size is ${width}x${height}; both sides must be at least 1.`);
  }
  const layers = stdout.match(/layers=(\d+)/);
  const measured: MeasuredSize = { width, height, layers: layers ? Number(layers[1]) : 1 };
  if (lacksAlpha(stdout)) measured.alpha = false;
  return measured;
}

/**
 * Reads "N bands, interpretation" from a vipsheader line. Alpha is the second of 2 bands
 * or the fourth of 4, except in CMYK (thumbnail.ts uses the same rule).
 */
function lacksAlpha(stdout: string): boolean {
  const header = stdout.match(/(\d+) bands?, ([a-z0-9-]+)/);
  if (!header) return false;
  const bands = Number(header[1]);
  return !(bands === 2 || (bands === 4 && header[2] !== "cmyk"));
}

/**
 * How many images the encoder handles: animation frames (all, or the first only), or
 * the layers and faces of a DDS or KTX2 source. A cubemap cut from one image counts as
 * one: its six faces hold about as many pixels as the source.
 */
export function layersToEncode(plan: PlanJob, sourceLayers: number, frameCount?: number): number {
  if (frameCount !== undefined && plan.output.frames === "array") return frameCount;
  if (frameCount !== undefined) return 1;
  return sourceLayers;
}

/** The full command list for a job. `info` carries the probe result where one ran. */
export function planSteps(job: PlanJob, info: PlanInfo = {}): Step[] {
  const { steps, files } = beforeEncode(job, info);
  const encode =
    job.output.tool === "basisu" ? basisuSteps(files, job.output) : [cttStep(files, job.output)];
  const wrap = job.output.compression === "lzma" ? [lzmaStep(job.output)] : [];
  return [...steps, ...encode, ...wrap];
}

/** The files the encoder is given, after decoding, resizing and flipping. */
export function encoderInputFiles(job: PlanJob, info: PlanInfo = {}): string[] {
  return beforeEncode(job, info).files;
}

/** Everything up to the encoder: decode, resize, flip. */
function beforeEncode(job: PlanJob, info: PlanInfo): Stage {
  const decode = decodeSteps(job, info);
  const prepare = prepareSteps(decode.files, job, info);
  const flip = job.output.flipY ? flipSteps(prepare.files) : { steps: [], files: prepare.files };
  return { steps: [...decode.steps, ...prepare.steps, ...flip.steps], files: flip.files };
}

// --- Stage 1: get the source into files the encoder reads ------------------------

type Stage = { steps: Step[]; files: string[] };

function decodeSteps(job: PlanJob, info: PlanInfo): Stage {
  const input = inputFileName(job.source.kind);
  switch (job.source.kind) {
    case "avif":
      // ctt has no AVIF decoder; libvips does (through libheif).
      return { steps: [vips(["copy", input, "decoded.png"])], files: ["decoded.png"] };

    case "jxl":
      // djxl, because VIPS_BLOCK_UNTRUSTED blocks libvips's JXL loader (DECISIONS).
      return { steps: [{ tool: "djxl", args: [input, "decoded.png"] }], files: ["decoded.png"] };

    case "gif":
    case "webp":
      return frameSteps(job, input, info);

    default:
      // ctt reads PNG, JPEG, TIFF, BMP, EXR, Radiance HDR, DDS and KTX2 directly.
      return { steps: [], files: [input] };
  }
}

/** GIF and WebP: one frame goes to ctt as-is; an animation is split by libvips. */
function frameSteps(job: PlanJob, input: string, info: PlanInfo): Stage {
  if (!job.source.mayBeAnimated) return { steps: [], files: [input] };
  const frameCount = info.frameCount;
  if (frameCount === undefined) {
    throw new Error("A possibly animated input needs the frame count from the probe step.");
  }
  if (frameCount === 1) return { steps: [], files: [input] };

  const wanted = job.output.frames === "first" ? 1 : frameCount;
  const files = Array.from({ length: wanted }, (_, i) => `frame_${i}.png`);
  const steps = files.map((file, i) => vips(["copy", `${input}[page=${i}]`, file]));
  return { steps, files };
}

// --- Stage 2: optional resize and power of two ----------------------------------

/**
 * libvips resizes each file. Colour is shrunk in linear light unless the output is read
 * as linear already (normal maps and masks are data, not colour, SPEC 3.4).
 */
function prepareSteps(files: string[], job: PlanJob, info: PlanInfo): Stage {
  const { output } = job;
  const { kind } = job.source;
  if (!wantsPrepare(output)) return { steps: [], files };
  if (!info.size) throw new Error("Resizing needs the input's size from the measuring step.");
  const linearLight = output.colorSpace !== "linear";
  const steps: Step[] = [];
  const prepared = files.map((file, i) => {
    const size = info.size as NonNullable<PlanInfo["size"]>;
    const keepColor = mayHideColor(kind, output, size);
    const result = prepareFileSteps(file, i, size, output, linearLight, keepColor);
    steps.push(...result.steps);
    return result.file;
  });
  return { steps, files: prepared };
}

// --- Stage 3: optional vertical flip ---------------------------------------------

/** No tool has a flip option, so libvips flips each file first (SPEC 3.3). */
function flipSteps(files: string[]): Stage {
  const flipped = files.map((_, i) => `flipped_${i}.png`);
  const steps = files.map((file, i) => vips(["flip", file, flipped[i], "vertical"]));
  return { steps, files: flipped };
}

// --- Stage 4: encode -------------------------------------------------------------

const CTT_QUALITY: Record<Quality, string> = { fast: "fast", normal: "basic", high: "slow" };
const CTT_LAYOUT: Record<CubemapLayout, string> = {
  cross: "cross",
  strip: "strip",
  panorama: "equirectangular",
};

/**
 * One ctt command. Several files without --cubemap make a 2D texture array, one layer
 * per file (animation frames).
 */
function cttStep(files: string[], output: ResolvedOutput): Step {
  const args = [...files, "-o", textureFileName(output), "-f", cttFormat(output)];
  args.push("--quality", CTT_QUALITY[output.quality]);
  if (output.mipmaps) {
    args.push("--mipmap");
    if (output.mipFilter) args.push("--mipmap-filter", output.mipFilter);
  }
  if (output.cubemap) args.push(...cubemapArguments(output));
  if (output.swizzle !== undefined) {
    // ctt does its alpha maths in float. With a swizzled-in alpha it would divide the
    // colour by it, so the input is declared opaque and the channels are copied as given.
    args.push("--swizzle", output.swizzle, "--input-alpha", "opaque");
  }
  if (output.colorSpace) args.push("--input-color-space", output.colorSpace);
  if (output.alpha) args.push("--output-alpha", output.alpha);
  // ctt takes the level attached with "=", or none for the default (docs/tools).
  if (output.supercompression === "zstd") args.push("--zstd");
  if (output.supercompression === "zlib") args.push("--zlib");
  return { tool: "ctt", args };
}

/**
 * The format as ctt is asked for it. ctt's default encoder for bc1, bc4 and bc5 (Intel)
 * writes the same bytes at every quality, so "high" names the AMD encoder, which searches
 * longer: about 0.3 to 12 dB closer on colour, mask and normal test images.
 */
function cttFormat(output: ResolvedOutput): string {
  const { format, quality } = output;
  const slower = quality === "high" && ["bc1", "bc4", "bc5"].includes(format);
  return slower ? `amd_${format}` : format;
}

/** The cubemap flags, shared by the ctt encode step and the float cubemap before basisu. */
function cubemapArguments(output: ResolvedOutput): string[] {
  if (!output.cubemap) return [];
  const args = ["--cubemap", "--cubemap-layout", CTT_LAYOUT[output.cubemap]];
  // A panorama's face size defaults to a quarter of its width (ctt help).
  if (output.cubemapFaceSize !== undefined) {
    args.push("--cubemap-face-size", `${output.cubemapFaceSize}`);
  }
  return args;
}

// Quality mapping from docs/SPEC.md 3.4, kept after the Cloudflare timings (M1b).
const BASISU_UASTC_LEVEL: Record<Quality, string> = { fast: "0", normal: "1", high: "3" };
const BASISU_6X6_LEVEL: Record<Quality, string> = { fast: "0", normal: "2", high: "5" };
const BASISU_MIP_FILTER: Record<MipFilter, string> = {
  triangle: "tent",
  "catmull-rom": "catmullrom",
  gaussian: "gaussian",
  lanczos3: "lanczos3",
};

function basisuMode(output: ResolvedOutput): string[] {
  switch (output.format) {
    case "astc_hdr_4x4":
      return ["-hdr", "-uastc_level", BASISU_UASTC_LEVEL[output.quality]];
    case "astc_hdr_6x6":
      return ["-hdr_6x6", "-hdr_6x6_level", BASISU_6X6_LEVEL[output.quality]];
    case "uastc_hdr_6x6":
      return ["-hdr_6x6i", "-hdr_6x6i_level", BASISU_6X6_LEVEL[output.quality]];
    default:
      throw new Error(`${output.format} is not a basisu format.`);
  }
}

/**
 * basisu commands. basisu takes six 2D faces and rejects a cubemap DDS, so a cubemap
 * goes through ctt (projection into a float cubemap) and our splitter first (SPEC 3.3).
 */
function basisuSteps(files: string[], output: ResolvedOutput): Step[] {
  const steps: Step[] = [];
  let inputs = files;
  if (output.cubemap) {
    const faces = Array.from({ length: CUBEMAP_FACES }, (_, i) => `face_${i}.dds`);
    steps.push({
      tool: "ctt",
      args: [...files, "-o", "cube.dds", "-f", "rgba16float", ...cubemapArguments(output)],
    });
    steps.push({ tool: "node", args: [SPLIT_CUBEMAP_SCRIPT, "cube.dds", "face"] });
    inputs = faces;
  }

  const args = [...basisuMode(output)];
  if (output.cubemap) args.push("-cubemap");
  if (output.mipmaps) {
    args.push("-mipmap");
    if (output.mipFilter) args.push("-mip_filter", BASISU_MIP_FILTER[output.mipFilter]);
  }
  // basisu supercompresses 4x4 and 6x6 KTX2 files with zstd unless told not to.
  if (output.supercompression === "none" && output.format !== "uastc_hdr_6x6") {
    args.push("-ktx2_no_zstandard");
  }
  args.push(...inputs, "-output_file", textureFileName(output));
  steps.push({ tool: "basisu", args });
  return steps;
}

// --- Stage 5: optional LZMA wrapper -----------------------------------------------

/**
 * A plain .lzma next to the texture. `--keep` leaves the texture in place, which the
 * size warning reads afterwards. `--force` replaces the file an earlier output of the same
 * job left under this name.
 */
function lzmaStep(output: ResolvedOutput): Step {
  return {
    tool: "xz",
    args: ["--format=lzma", "-6", "--keep", "--force", textureFileName(output)],
  };
}

function vips(args: string[]): Step {
  return { tool: "vips", args };
}
