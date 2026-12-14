import type { ResolvedOutput } from "./resolve.ts";
import { type PlanInfo, type PlanJob, encoderInputFiles, textureFileName } from "./routing.ts";
import { type Step } from "./types.ts";

// The commands that make a job's preview (docs/SPEC.md 7.3), as plain functions with no
// I/O, unit tested in test/preview.test.ts.
//
// The preview shows the encoded texture where a tool in the image can decode it, and the
// image the encoder was given everywhere else (DECISIONS 2026-12-13). ctt decodes no
// compressed texture; basisu decodes BC1 to BC5 and BC7 in DDS, and ASTC LDR in KTX2.

/** Longest side of the preview, in pixels. It never enlarges. */
export const PREVIEW_SIZE = 256;

/** The most time a preview may take; the job goes on without one after that. */
export const PREVIEW_TIMEOUT_MS = 60_000;

export const PREVIEW_FILE = "preview.webp";

/**
 * Largest side that is decoded whole: a KTX2, or a DDS without mipmaps. basisu decodes it
 * into every format it knows, which takes too long above this.
 */
const MAX_DECODE_SIDE = 2048;

export const DECODABLE_DDS_FORMATS: readonly string[] = [
  "bc1",
  "bc2",
  "bc3",
  "bc4",
  "bc5",
  "bc7",
  "rgba8unorm",
];

export const EXTRACT_LEVEL_SCRIPT = "/opt/paparazzi/tools/extract-dds-level.ts";

/** What the preview shows: the encoded texture, or the image that went into the encoder. */
export type PreviewOf = "texture" | "source";

export type PreviewAttempt = { of: PreviewOf; steps: Step[] };

type PreviewedOutput = Pick<
  ResolvedOutput,
  "container" | "format" | "supercompression" | "mipmaps"
>;

/** True when what the preview shows depends on the written file's size. */
export function needsWrittenSize(output: Pick<PreviewedOutput, "container" | "mipmaps">): boolean {
  return output.container === "ktx2" || !output.mipmaps;
}

/** True when the preview can show this output itself. */
export function previewsTexture(
  output: PreviewedOutput,
  written?: { width: number; height: number },
): boolean {
  const small = written !== undefined && Math.max(written.width, written.height) <= MAX_DECODE_SIDE;
  // A DDS with mipmaps always has a level small enough, whatever its size.
  if (output.container === "dds") {
    return DECODABLE_DDS_FORMATS.includes(output.format) && (output.mipmaps || small);
  }
  // ASTC HDR starts with the same prefix and decodes only to EXR, which libvips cannot read.
  const astcLdr = output.format.startsWith("astc_") && !output.format.startsWith("astc_hdr_");
  return astcLdr && output.supercompression !== "zlib" && small;
}

/**
 * The ways to make the preview, best first: the caller runs the next one when one fails.
 * Runs after the job's first output, whose files are still in the sandbox.
 */
export function previewAttempts(
  job: PlanJob,
  info: PlanInfo = {},
  written?: { width: number; height: number },
): PreviewAttempt[] {
  const source: PreviewAttempt = { of: "source", steps: sourceSteps(job, info) };
  if (!previewsTexture(job.output, written)) return [source];
  const texture = textureFileName(job.output);
  const steps = job.output.container === "dds" ? ddsSteps(texture) : ktx2Steps(texture);
  return [{ of: "texture", steps }, source];
}

/** One mip level out of the DDS, decoded by basisu, then shrunk to a WebP. */
function ddsSteps(texture: string): Step[] {
  return [
    { tool: "node", args: [EXTRACT_LEVEL_SCRIPT, texture, "preview_level.dds"] },
    unpack("preview_level.dds"),
    thumbnail("preview_level_unpacked_rgba_RGBA32_face_0_layer_0000.png"),
  ];
}

/** basisu writes a KTX2's colour and alpha as two files, so libvips joins them again. */
function ktx2Steps(texture: string): Step[] {
  const name = texture.slice(0, texture.lastIndexOf("."));
  const colour = `${name}_unpacked_rgb_RGBA32_level_0_face_0_layer0000.png`;
  const alpha = `${name}_unpacked_a_RGBA32_0_0_0000.png`;
  return [
    unpack(texture),
    { tool: "vips", args: ["extract_band", alpha, "preview_alpha.png", "0"] },
    { tool: "vips", args: ["bandjoin", `${colour} preview_alpha.png`, "preview_rgba.png"] },
    thumbnail("preview_rgba.png"),
  ];
}

/**
 * The image the encoder was given: before the channel swizzle and the cubemap projection.
 * libvips reads most of them; ctt first turns the others into an uncompressed DDS.
 */
function sourceSteps(job: PlanJob, info: PlanInfo): Step[] {
  const [file] = encoderInputFiles(job, info);
  if (/\.(png|jpg|tif|gif|webp)$/.test(file)) return [thumbnail(file)];
  const args = [file, "-o", "preview_source.dds", "-f", "rgba8unorm", "--mipmap"];
  // HDR values are linear; an 8-bit picture of them needs the sRGB curve.
  if (job.source.dynamicRange === "hdr") args.push("--output-color-space", "srgb");
  return [{ tool: "ctt", args }, ...ddsSteps("preview_source.dds")];
}

function unpack(file: string): Step {
  return { tool: "basisu", args: ["-unpack", "-no_ktx", file] };
}

function thumbnail(file: string): Step {
  // --no-rotate so EXIF orientation is treated as the encoder treats it.
  const args = ["thumbnail", file, PREVIEW_FILE, `${PREVIEW_SIZE}`];
  args.push("--height", `${PREVIEW_SIZE}`, "--size", "down", "--no-rotate");
  return { tool: "vips", args };
}
