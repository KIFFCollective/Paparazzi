import { z } from "zod";
import {
  BC3NM_SWIZZLE,
  MAX_CUBEMAP_FACE_SIZE,
  MAX_OUTPUTS,
  MAX_TARGET_DIMENSION,
  SWIZZLE_CHARACTERS,
  SWIZZLE_LENGTH,
} from "./constants.ts";
import { invalidField } from "./errors.ts";
import {
  type Container,
  FORMAT_IDS,
  FORMATS,
  type FormatInfo,
  type Tool,
  UNAVAILABLE_FORMATS,
  findFormat,
  isSignedFormat,
  storedChannels,
  supercompressionChoices,
} from "./formats.ts";
import {
  FITS,
  POWER_OF_TWO_METHODS,
  POWER_OF_TWO_MODES,
  type Fit,
  type PowerOfTwoMethod,
  RESIZABLE_SOURCES,
  preparedSize,
  targetSizeProblem,
} from "./prepare.ts";
import { EXPOSED_PRESET_NAMES, applyPreset, phoneSpec } from "./presets.ts";
import type { DynamicRange, InputKind } from "./sniff.ts";

// Request schemas and the rules that decide whether a requested output can be made
// from a given source (docs/SPEC.md 3.2 to 3.4 and 7).
//
// zod checks the shape of each request. Rules that depend on the source file (its kind
// and dynamic range) or on several fields at once live in resolveOutput below, in one
// readable list, so every rule is in one place and unit tested (test/options.test.ts).

export const QUALITIES = ["fast", "normal", "high"] as const;
export const USAGES = ["color", "normal", "mask", "hdr"] as const;
export const MIP_FILTERS = ["triangle", "catmull-rom", "gaussian", "lanczos3"] as const;
export const COLOR_SPACES = ["srgb", "linear"] as const;
export const ALPHA_MODES = ["straight", "premultiplied", "opaque"] as const;
export const SUPERCOMPRESSIONS = ["none", "zstd", "zlib"] as const;
export const FRAME_MODES = ["array", "first"] as const;
export const CUBEMAP_LAYOUTS = ["cross", "strip", "panorama"] as const;
export const NORMAL_LAYOUTS = ["rg", "bc3nm"] as const;
export const COMPRESSIONS = ["none", "lzma"] as const;

export type Quality = (typeof QUALITIES)[number];
export type Usage = (typeof USAGES)[number];
export type MipFilter = (typeof MIP_FILTERS)[number];
export type ColorSpace = (typeof COLOR_SPACES)[number];
export type AlphaMode = (typeof ALPHA_MODES)[number];
export type Supercompression = (typeof SUPERCOMPRESSIONS)[number];
export type FrameMode = (typeof FRAME_MODES)[number];
export type CubemapLayout = (typeof CUBEMAP_LAYOUTS)[number];
export type NormalLayout = (typeof NORMAL_LAYOUTS)[number];
export type Compression = (typeof COMPRESSIONS)[number];

/** Animated inputs become a texture array with at most this many layers (SPEC 3.3). */
export const MAX_FRAMES = 256;

/**
 * Largest upload accepted. Provisional: files must also be copied into the sandbox
 * (SPEC 5.4, 150 MiB proven) and fit the job time budget. Revisit with pricing (M3).
 */
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

// --- Request shapes -------------------------------------------------------------

export const outputSpecSchema = z.strictObject({
  // Named defaults (presets.ts). Every other field overrides what the preset would fill in.
  preset: z.enum(EXPOSED_PRESET_NAMES).optional(),
  // A plain string here, checked against the catalog in resolveOutput, so that formats
  // v1 does not write get their specific reason instead of a generic enum error.
  format: z.string().optional(),
  usage: z.enum(USAGES).optional(),
  container: z.enum(["dds", "ktx2"]).optional(),
  quality: z.enum(QUALITIES).optional(),
  mipmaps: z.boolean().optional(),
  mipFilter: z.enum(MIP_FILTERS).optional(),
  colorSpace: z.enum(COLOR_SPACES).optional(),
  alpha: z.enum(ALPHA_MODES).optional(),
  supercompression: z.enum(SUPERCOMPRESSIONS).optional(),
  frames: z.enum(FRAME_MODES).optional(),
  cubemap: z.enum(CUBEMAP_LAYOUTS).optional(),
  flipY: z.boolean().optional(),
  // The prepare step (SPEC 3.4). Whole numbers from 1 up to the largest texture side.
  maxSize: targetSide().optional(),
  width: targetSide().optional(),
  height: targetSide().optional(),
  fit: z.enum(FITS).optional(),
  powerOfTwo: z.enum(POWER_OF_TWO_MODES).optional(),
  powerOfTwoMethod: z.enum(POWER_OF_TWO_METHODS).optional(),
  // Channels and cubemap size (SPEC 3.4). Checked against the other fields in resolveOutput.
  swizzle: swizzleString().optional(),
  normalLayout: z.enum(NORMAL_LAYOUTS).optional(),
  cubemapFaceSize: z
    .int("cubemapFaceSize must be a whole number.")
    .min(1, "cubemapFaceSize must be at least 1.")
    .max(
      MAX_CUBEMAP_FACE_SIZE,
      `cubemapFaceSize is limited to ${MAX_CUBEMAP_FACE_SIZE} pixels, so the float projection stays within memory limits.`,
    )
    .optional(),
  // A last step on the finished file: a plain .lzma around the DDS or KTX2 (SPEC 3.2).
  compression: z.enum(COMPRESSIONS).optional(),
});

/**
 * Exactly four characters, each one of `rgba01`. Checked here so nothing else reaches
 * the ctt command line (AGENTS.md).
 */
function swizzleString() {
  const allowed = new RegExp(`^[${SWIZZLE_CHARACTERS}]{${SWIZZLE_LENGTH}}$`);
  return z
    .string()
    .regex(
      allowed,
      `swizzle must be exactly ${SWIZZLE_LENGTH} characters, each one of "${SWIZZLE_CHARACTERS}" (lower case).`,
    );
}

/** A side length: a whole number, at least 1, at most the largest texture side. */
function targetSide() {
  return z
    .int("Sizes must be whole numbers.")
    .min(1, "Sizes must be at least 1.")
    .max(MAX_TARGET_DIMENSION, `Sizes are limited to ${MAX_TARGET_DIMENSION} pixels.`);
}

export type OutputSpec = z.infer<typeof outputSpecSchema>;

export const submitJobSchema = z.strictObject({
  // Lists from the start so batches and multi-file inputs can be added later without
  // breaking clients. One input for now (DECISIONS 2026-11-06).
  inputs: z.array(z.uuid()).length(1, "v1 takes exactly one input per job."),
  outputs: z
    .array(outputSpecSchema)
    .min(1, "A job needs at least one output.")
    .max(MAX_OUTPUTS, `A job writes at most ${MAX_OUTPUTS} outputs.`),
});

export type SubmitJobRequest = z.infer<typeof submitJobSchema>;

export const createUploadSchema = z.strictObject({
  fileName: z.string().min(1).max(255),
  size: z
    .int()
    .positive()
    .max(MAX_UPLOAD_BYTES, `Uploads are limited to ${MAX_UPLOAD_BYTES} bytes for now.`),
});

export type CreateUploadRequest = z.infer<typeof createUploadSchema>;

// Arguments of the MCP tools that name one upload or job. Over HTTP the ID is in the path.
export const uploadIdSchema = z.strictObject({ uploadId: z.uuid() });
export const jobIdSchema = z.strictObject({ jobId: z.uuid() });

// --- Resolving an output against its source -------------------------------------

/** What resolveOutput needs to know about the source (stored on the upload row). */
export type SourceInfo = {
  kind: InputKind;
  dynamicRange: DynamicRange;
  mayBeAnimated: boolean;
};

/** A fully decided output: every default filled in. Stored on the job row. */
export type ResolvedOutput = {
  format: string;
  tool: Tool;
  container: Container;
  usage: Usage;
  quality: Quality;
  mipmaps: boolean;
  mipFilter?: MipFilter;
  colorSpace?: ColorSpace;
  alpha?: AlphaMode;
  supercompression: Supercompression;
  frames: FrameMode;
  cubemap?: CubemapLayout;
  flipY: boolean;
  // Prepare step (prepare.ts). Each is present only when the request asked for it.
  maxSize?: number;
  width?: number;
  height?: number;
  fit?: Fit;
  powerOfTwo?: "up" | "down" | "nearest";
  powerOfTwoMethod?: PowerOfTwoMethod;
  // Channel and cubemap options. The swizzle is what ctt gets: a normalLayout of "bc3nm"
  // is stored as its swizzle too, and normalLayout records what was asked.
  swizzle?: string;
  normalLayout?: NormalLayout;
  cubemapFaceSize?: number;
  /** Present only when the result is wrapped. */
  compression?: "lzma";
  /** The preset the request named, kept for the record. */
  preset?: OutputSpec["preset"];
};

/** The format each usage picks when the caller names none (SPEC 3.4). */
const USAGE_FORMAT: Record<Usage, string> = {
  color: "bc7",
  normal: "bc5",
  mask: "bc4",
  hdr: "bc6h",
};

/** basisu reads EXR and Radiance HDR; it is not given DDS or KTX2 sources (SPEC 3.3). */
const BASISU_SOURCES: readonly InputKind[] = ["exr", "radiance"];

/** Existing textures may be re-encoded to any format ctt writes (SPEC 3.3). */
const TEXTURE_SOURCES: readonly InputKind[] = ["dds", "ktx2"];

export type Resolution = { output: ResolvedOutput; notes: string[] };

/**
 * Checks one requested output against the source and fills in the defaults. Throws an
 * ApiError naming the field for anything that cannot be made. `path` is the field
 * prefix used in errors, for example `outputs.0`.
 */
export function resolveOutput(request: OutputSpec, source: SourceInfo, path: string): Resolution {
  const field = (name: string) => `${path}.${name}`;
  const { spec, notes } = request.preset
    ? applyPreset(request, request.preset, source)
    : { spec: request, notes: [] as string[] };

  // 0. Resize options on an HDR source get their own message, ahead of the format rules.
  rejectHdrResize(spec, source, field);

  // 1. The format, from the request or from the usage preset.
  const usage = spec.usage ?? "color";
  const normalLayout = resolveNormalLayout(spec, usage, field);
  const formatId = spec.format ?? (normalLayout === "bc3nm" ? "bc3" : USAGE_FORMAT[usage]);
  const format = findFormat(formatId);
  if (!format) {
    const reason = UNAVAILABLE_FORMATS[formatId] ?? `Unknown format "${formatId}".`;
    throw invalidField(field("format"), reason, FORMAT_IDS);
  }

  // 2. Dynamic range: no HDR from SDR, and no SDR compression of HDR sources except
  //    re-encoding existing textures.
  if (usage === "hdr" && source.dynamicRange !== "hdr") {
    throw invalidField(
      field("usage"),
      'usage "hdr" needs an HDR source: EXR, Radiance HDR, or a float DDS or KTX2.',
      USAGES.filter((u) => u !== "hdr"),
    );
  }
  if (format.range === "hdr" && source.dynamicRange !== "hdr") {
    throw invalidField(
      field("format"),
      `${format.id} is an HDR format and the source is SDR. HDR outputs from SDR sources are not offered.`,
      idsWhere((f) => f.range !== "hdr"),
    );
  }
  if (
    format.range === "sdr" &&
    source.dynamicRange === "hdr" &&
    !TEXTURE_SOURCES.includes(source.kind)
  ) {
    throw invalidField(
      field("format"),
      `${format.id} is an SDR format and the source is HDR. Choose an HDR or uncompressed format.`,
      idsWhere((f) => f.range !== "sdr"),
    );
  }

  if (normalLayout === "bc3nm" && format.id !== "bc3") {
    throw invalidField(
      field("format"),
      `The bc3nm layout is stored as bc3, not ${format.id}. Leave format out, or use bc3.`,
      ["bc3"],
    );
  }

  // 3. Tool limits.
  if (format.tool === "basisu" && !BASISU_SOURCES.includes(source.kind)) {
    throw invalidField(
      field("format"),
      `${format.id} is encoded by basisu, which takes EXR or Radiance HDR sources only.`,
      idsWhere((f) => f.tool === "ctt" && f.range !== "sdr"),
    );
  }
  if (format.tool === "basisu" && spec.colorSpace !== undefined) {
    throw invalidField(field("colorSpace"), `${format.id} is always linear; leave colorSpace out.`);
  }
  if (format.tool === "basisu" && spec.alpha !== undefined && spec.alpha !== "opaque") {
    throw invalidField(field("alpha"), `${format.id} has no alpha channel.`, ["opaque"]);
  }

  // 4. Container: DDS by default, KTX2 for formats DDS cannot hold (SPEC 3.2).
  const container = resolveContainer(format, spec.container, field("container"), notes);

  // 5. Supercompression is a KTX2 feature, and each tool offers its own set.
  const supercompression = spec.supercompression ?? "none";
  if (supercompression !== "none" && container !== "ktx2") {
    throw invalidField(field("supercompression"), "Supercompression needs a KTX2 container.", [
      "none",
    ]);
  }
  const choices = supercompressionChoices(format);
  if (!choices.includes(supercompression)) {
    throw invalidField(
      field("supercompression"),
      `${format.id} does not support ${supercompression} supercompression.`,
      choices,
    );
  }

  // 6. Mipmaps and their filter.
  const mipmaps = spec.mipmaps ?? true;
  if (spec.mipFilter !== undefined && !mipmaps) {
    throw invalidField(field("mipFilter"), "mipFilter needs mipmaps to be on.");
  }

  // 7. Orientation and layout.
  const flipY = spec.flipY ?? false;
  if (flipY && !RESIZABLE_SOURCES.includes(source.kind)) {
    throw invalidField(
      field("flipY"),
      `flipY is not available for ${source.kind} sources yet (no tool in the image can flip them).`,
    );
  }
  const frames = spec.frames ?? "array";
  if (spec.cubemap !== undefined && source.mayBeAnimated && frames === "array") {
    throw invalidField(
      field("frames"),
      'An animated input cannot become a cubemap. Set frames to "first" to use its first frame.',
      ["first"],
    );
  }

  // 8. Resize and power of two.
  const prepare = resolvePrepare(spec, source, field);

  // 8b. Channel swizzle and cubemap face size.
  const swizzle = resolveSwizzle(spec, normalLayout, format, field);
  if (swizzle !== undefined && spec.alpha !== undefined) {
    throw invalidField(
      field("alpha"),
      "alpha cannot be combined with swizzle or normalLayout bc3nm: the channels are written exactly as the swizzle says.",
    );
  }
  if (spec.cubemapFaceSize !== undefined && spec.cubemap !== "panorama") {
    throw invalidField(
      field("cubemapFaceSize"),
      'cubemapFaceSize needs cubemap "panorama": only a panorama is projected onto faces of a chosen size.',
    );
  }

  // 9. Normal maps and masks hold data, not colors, so they are read as linear. So do the
  //    signed formats, whose values are remapped as they are stored.
  if (isSignedFormat(format.id) && spec.colorSpace === "srgb") {
    throw invalidField(
      field("colorSpace"),
      `${format.id} holds signed data, not colour; leave colorSpace out.`,
      ["linear"],
    );
  }
  const holdsData = usage === "normal" || usage === "mask" || isSignedFormat(format.id);
  const colorSpace = spec.colorSpace ?? (holdsData ? "linear" : undefined);

  const output: ResolvedOutput = {
    format: format.id,
    tool: format.tool,
    container,
    usage,
    quality: spec.quality ?? "normal",
    mipmaps,
    supercompression,
    frames,
    flipY,
  };
  if (spec.mipFilter !== undefined) output.mipFilter = spec.mipFilter;
  if (colorSpace !== undefined) output.colorSpace = colorSpace;
  if (spec.alpha !== undefined) output.alpha = spec.alpha;
  if (spec.cubemap !== undefined) output.cubemap = spec.cubemap;
  Object.assign(output, prepare);
  if (normalLayout !== undefined) output.normalLayout = normalLayout;
  if (swizzle !== undefined) output.swizzle = swizzle;
  if (spec.cubemapFaceSize !== undefined) output.cubemapFaceSize = spec.cubemapFaceSize;
  if (spec.preset !== undefined) output.preset = spec.preset;
  if (spec.compression === "lzma") {
    output.compression = "lzma";
    notes.push(
      "The result is a standard .lzma file (xz, preset 6), a compressed binary. Decompress it to get the texture.",
    );
  }
  return { output, notes };
}

export type JobResolution = { outputs: ResolvedOutput[]; notes: string[] };

/**
 * Every file a job will write, in request order. A preset with a phone format adds its
 * phone file straight after the output that asked for it, so a request's first output is
 * always the job's first result.
 */
export function resolveOutputs(specs: OutputSpec[], source: SourceInfo): JobResolution {
  const outputs: ResolvedOutput[] = [];
  const notes: string[] = [];
  specs.forEach((spec, i) => {
    const path = `outputs.${i}`;
    const main = resolveOutput(spec, source, path);
    const phone = phoneSpec(spec, source);
    const added = phone.spec ? resolveOutput(phone.spec, source, path) : undefined;
    // With one request, the notes need no label.
    const label = specs.length > 1 ? `${path}: ` : "";
    for (const resolution of added ? [main, added] : [main]) {
      outputs.push(resolution.output);
      notes.push(...resolution.notes.map((note) => label + note));
    }
    if (phone.note) notes.push(label + phone.note);
  });
  if (outputs.length > MAX_OUTPUTS) {
    throw invalidField(
      "outputs",
      `This asks for ${outputs.length} files and a job writes at most ${MAX_OUTPUTS}. A preset ` +
        "with a phone format writes two files unless you name a format.",
    );
  }
  return { outputs, notes: [...new Set(notes)] };
}

/** normalLayout belongs to usage "normal". "rg" is BC5 as before; "bc3nm" is built by swizzle. */
function resolveNormalLayout(
  spec: OutputSpec,
  usage: Usage,
  field: (name: string) => string,
): NormalLayout | undefined {
  if (spec.normalLayout === undefined) return undefined;
  if (usage !== "normal") {
    throw invalidField(field("normalLayout"), 'normalLayout needs usage "normal".');
  }
  return spec.normalLayout;
}

/**
 * The swizzle ctt gets, or undefined. ctt's alpha maths would divide the colour by a
 * swizzled-in alpha, so a swizzled texture is written as the swizzle says and the alpha
 * option is refused (routing.ts passes `--input-alpha opaque`).
 */
function resolveSwizzle(
  spec: OutputSpec,
  normalLayout: NormalLayout | undefined,
  format: FormatInfo,
  field: (name: string) => string,
): string | undefined {
  if (normalLayout === "bc3nm") {
    if (spec.swizzle !== undefined) {
      throw invalidField(
        field("swizzle"),
        `normalLayout "bc3nm" sets its own swizzle (${BC3NM_SWIZZLE}); leave swizzle out.`,
      );
    }
    return BC3NM_SWIZZLE;
  }
  if (spec.swizzle === undefined) return undefined;
  if (format.tool === "basisu") {
    throw invalidField(
      field("swizzle"),
      `${format.id} is encoded by basisu, which has no channel swizzle here; use a ctt format or leave swizzle out.`,
    );
  }
  const channels = storedChannels(format);
  if (channels < SWIZZLE_LENGTH) {
    throw invalidField(
      field("swizzle"),
      `${format.id} stores ${channels} channel${channels === 1 ? "" : "s"}, so a four-channel swizzle would drop the rest. Choose a four-channel format (for example bc7, bc3 or rgba8unorm) or leave swizzle out.`,
    );
  }
  return spec.swizzle;
}

/** True when the request has any resize option set (powerOfTwo "none" is not one). */
function asksForPrepare(spec: OutputSpec): boolean {
  const { maxSize, width, height, fit, powerOfTwo } = spec;
  return (
    [maxSize, width, height, fit].some((value) => value !== undefined) ||
    (powerOfTwo !== undefined && powerOfTwo !== "none")
  );
}

/** EXR and Radiance cannot be resized (DECISIONS 2026-12-09); say so before anything else. */
function rejectHdrResize(spec: OutputSpec, source: SourceInfo, field: (name: string) => string) {
  if ((source.kind !== "exr" && source.kind !== "radiance") || !asksForPrepare(spec)) return;
  const name =
    spec.maxSize !== undefined
      ? "maxSize"
      : spec.width !== undefined
        ? "width"
        : spec.height !== undefined
          ? "height"
          : spec.fit !== undefined
            ? "fit"
            : "powerOfTwo";
  throw invalidField(
    field(name),
    `Resizing HDR sources is not available: libvips cannot read ${source.kind} files. ` +
      "Leave out maxSize, width, height, fit and powerOfTwo.",
  );
}

/** The prepare fields to store, after checking them against each other and the source. */
function resolvePrepare(
  spec: OutputSpec,
  source: SourceInfo,
  field: (name: string) => string,
): Partial<ResolvedOutput> {
  const { maxSize, width, height, fit, powerOfTwo, powerOfTwoMethod } = spec;
  const powerOfTwoOn = powerOfTwo !== undefined && powerOfTwo !== "none";
  const asked = asksForPrepare(spec);

  // Fields that only make sense together.
  if (maxSize !== undefined && (width !== undefined || height !== undefined)) {
    throw invalidField(field("maxSize"), "Use maxSize, or width and height, not both.");
  }
  if ((width === undefined) !== (height === undefined)) {
    const missing = width === undefined ? "width" : "height";
    throw invalidField(field(missing), "width and height go together: give both.");
  }
  if (fit !== undefined && width === undefined) {
    throw invalidField(field("fit"), "fit needs width and height.");
  }
  if (powerOfTwoMethod !== undefined && !powerOfTwoOn) {
    throw invalidField(
      field("powerOfTwoMethod"),
      'powerOfTwoMethod needs powerOfTwo set to "up", "down" or "nearest".',
    );
  }
  if (width !== undefined && height !== undefined && (fit ?? "contain") !== "contain") {
    // fill and cover make exactly this box, so its final size is known now, after the
    // power-of-two rounding. A contain result depends on the input and is checked in the job.
    const problem = targetSizeProblem(
      preparedSize(
        { width, height },
        { width, height, fit, powerOfTwo: powerOfTwoOn ? powerOfTwo : undefined },
      ),
    );
    if (problem) throw invalidField(field("width"), problem);
  }
  if (!asked) return {};

  // The source must be one libvips can resize.
  const firstField = field(
    maxSize !== undefined ? "maxSize" : width !== undefined ? "width" : "powerOfTwo",
  );
  if (!RESIZABLE_SOURCES.includes(source.kind)) {
    throw invalidField(
      firstField,
      `Resizing is not available for ${source.kind} sources yet (no tool in the image can resize them).`,
    );
  }
  // A cubemap is cut from one picture by ctt, so its shape must stay as it was.
  if (spec.cubemap !== undefined && (width !== undefined || powerOfTwoOn)) {
    throw invalidField(
      field(width !== undefined ? "width" : "powerOfTwo"),
      "A cubemap source keeps its shape: use maxSize on a panorama to shrink it, and leave out width, height, fit and powerOfTwo.",
    );
  }
  // A cross or strip must divide into six equal squares, which a resize cannot promise.
  if (spec.cubemap !== undefined && spec.cubemap !== "panorama" && maxSize !== undefined) {
    throw invalidField(
      field("maxSize"),
      `maxSize cannot be used with a ${spec.cubemap} cubemap: the resized image might not divide into six faces. Resize the source first, or use a panorama.`,
    );
  }
  const prepare: Partial<ResolvedOutput> = {};
  if (maxSize !== undefined) prepare.maxSize = maxSize;
  if (width !== undefined && height !== undefined) {
    prepare.width = width;
    prepare.height = height;
    prepare.fit = fit ?? "contain";
  }
  if (powerOfTwoOn) {
    prepare.powerOfTwo = powerOfTwo;
    prepare.powerOfTwoMethod = powerOfTwoMethod ?? "stretch";
  }
  return prepare;
}

function resolveContainer(
  format: FormatInfo,
  requested: Container | undefined,
  path: string,
  notes: string[],
): Container {
  if (requested !== undefined) {
    if (!format.containers.includes(requested)) {
      throw invalidField(path, `${format.id} can only be written as KTX2.`, format.containers);
    }
    return requested;
  }
  if (format.containers.includes("dds")) return "dds";
  notes.push(`${format.id} can only be written as KTX2, so the output is KTX2.`);
  return "ktx2";
}

function idsWhere(test: (format: FormatInfo) => boolean): string[] {
  return FORMATS.filter(test).map((format) => format.id);
}
