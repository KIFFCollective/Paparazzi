import {
  BC3NM_SWIZZLE,
  MAX_CUBEMAP_FACE_SIZE,
  MAX_OUTPUTS,
  MAX_SOURCE_PIXELS,
  MAX_TARGET_DIMENSION,
  MAX_TARGET_PIXELS,
  SWIZZLE_CHARACTERS,
  SWIZZLE_LENGTH,
} from "./limits.ts";
import { FORMATS, UNAVAILABLE_FORMATS, supercompressionChoices } from "./formats.ts";
import {
  ALPHA_MODES,
  COLOR_SPACES,
  COMPRESSIONS,
  CUBEMAP_LAYOUTS,
  FRAME_MODES,
  MIP_FILTERS,
  NORMAL_LAYOUTS,
  QUALITIES,
} from "./schema.ts";
import { MAX_FRAMES, MAX_UPLOAD_BYTES } from "./options.ts";
import { FITS, POWER_OF_TWO_METHODS, POWER_OF_TWO_MODES } from "./prepare.ts";
import { PART_SIZE } from "../uploads/multipart.ts";
import { EXPOSED_PRESET_NAMES } from "./preset-table.ts";

// What GET /api/formats (and the MCP list_formats tool, M1b) return: everything a
// client needs to build a valid job without trial and error (docs/SPEC.md 7).

export function listFormats() {
  return {
    formats: FORMATS.map((format) => ({
      id: format.id,
      description: format.description,
      range: format.range,
      containers: format.containers,
      defaultContainer: format.containers.includes("dds") ? "dds" : "ktx2",
      supercompression: supercompressionChoices(format),
    })),
    unavailable: UNAVAILABLE_FORMATS,
    inputs: {
      sdr: ["png", "jpeg", "tiff", "bmp", "gif", "webp", "avif", "jxl"],
      hdr: ["exr", "radiance"],
      textures: ["dds", "ktx2"],
      notAccepted: { heic: "not supported yet", tga: "not supported yet" },
    },
    usages: {
      color: { format: "bc7", colorSpace: "srgb" },
      normal: { format: "bc5", colorSpace: "linear" },
      mask: { format: "bc4", colorSpace: "linear" },
      hdr: { format: "bc6h", colorSpace: "linear", needs: "an HDR source" },
    },
    options: {
      quality: QUALITIES,
      mipFilter: MIP_FILTERS,
      colorSpace: COLOR_SPACES,
      alpha: ALPHA_MODES,
      frames: FRAME_MODES,
      cubemap: CUBEMAP_LAYOUTS,
      fit: FITS,
      powerOfTwo: POWER_OF_TWO_MODES,
      powerOfTwoMethod: POWER_OF_TWO_METHODS,
      normalLayout: NORMAL_LAYOUTS,
      compression: COMPRESSIONS,
    },
    compressionOptions: {
      lzma:
        "Wraps the finished DDS or KTX2 in a standard .lzma file (xz, preset 6): a compressed binary that " +
        "must be decompressed before use. Adds time to the job. Default: none.",
    },
    // Named defaults for an output; GET /api/presets describes them.
    presets: EXPOSED_PRESET_NAMES,
    // Sizes are whole numbers of pixels from 1 up to limits.maxTargetDimension.
    sizeOptions: {
      maxSize: "Longest side in pixels. Only shrinks: a smaller image is left alone.",
      "width, height":
        "Both together, in pixels. They may enlarge. fit says how the image meets the box: " +
        '"contain" (default) keeps its shape and fits inside, so a side may come out smaller; ' +
        '"cover" keeps its shape, fills the box and crops the centre; "fill" stretches to the exact size.',
      powerOfTwo:
        'Rounds each side to a power of two: "up", "down" or "nearest" (a tie goes up), or "none" (default). ' +
        "Applied after any resize.",
      powerOfTwoMethod:
        '"stretch" (default) scales the image to the new size. "pad" keeps its shape and centres it on a ' +
        "transparent (black if there is no alpha) canvas, shrinking it only if it does not fit.",
    },
    channelOptions: {
      swizzle:
        `Exactly ${SWIZZLE_LENGTH} characters from "${SWIZZLE_CHARACTERS}", one for each output channel in the order ` +
        'red, green, blue, alpha. "r", "g", "b" and "a" copy that source channel; "0" and "1" write a constant. ' +
        'Examples: "bgra" swaps red and blue, "rgb1" makes the texture opaque, "r000" keeps only red. ' +
        "The channels are written exactly as given, so it cannot be combined with alpha. Formats that store four channels only (so not BC4, BC5, BC6H, EAC or ETC1 and ETC2 RGB), and not the basisu HDR formats.",
      normalLayout:
        'Only with usage "normal". "rg" (default) is the BC5 layout: red and green hold X and Y. ' +
        `"bc3nm" is BC3 with red moved to alpha, green copied to blue and red cleared (swizzle "${BC3NM_SWIZZLE}"); ` +
        "the format is bc3 and cannot be changed. Cannot be combined with swizzle or alpha.",
      cubemapFaceSize:
        `Only with cubemap "panorama". The edge of each cubemap face in pixels, 1 to ${MAX_CUBEMAP_FACE_SIZE}. ` +
        "Default: a quarter of the panorama's width; if that is over the limit the job fails, so set this or use maxSize.",
    },
    rules: [
      'quality "normal" is the default. "high" searches longer where the encoder can. The file is the same as at ' +
        '"normal" for bc3, bc4s, bc5s, etc2_rgba, eac_r, eac_rg and uncompressed formats at any quality, and for bc1, bc2, ' +
        'bc4 and bc5 at "fast"; such a request gets a warning. For etc1 and etc2_rgb it depends on the image.',
      "bc4s and bc5s store a 0..1 source as -1..1 (value * 2 - 1), the form shaders read signed normal maps in, and " +
        "treat it as data, so colorSpace srgb is refused. A source that already holds negative red or green values " +
        "where it is not fully transparent (a signed float or snorm texture) is stored as it is.",
      "bc6hsf is much less accurate than bc6h with this encoder (about 5% against 0.2% typical error). Use bc6h unless you need negative values.",
      "Fully transparent pixels keep their colour, through resizing too, unless alpha is opaque or premultiplied.",
      "A job takes one input and writes 1 to limits.maxOutputs files, one per output (web-ktx2 with no format writes two). Their estimated times are added together.",
      "swizzle needs exactly four characters from rgba01, and cannot be combined with alpha or normalLayout bc3nm.",
      'normalLayout works with usage "normal" only; cubemapFaceSize works with cubemap "panorama" only.',
      "Resizing EXR and Radiance HDR sources is not available: ctt cannot pick a mip level as the starting size, and libvips cannot read them.",
      "HDR formats need an HDR source; SDR formats need an SDR source (DDS and KTX2 sources may be re-encoded to any ctt format).",
      "astc_hdr_4x4, astc_hdr_6x6 and uastc_hdr_6x6 take EXR or Radiance HDR sources only.",
      "Supercompression needs a KTX2 container.",
      "flipY works for PNG, JPEG, TIFF, GIF, WebP, AVIF and JPEG XL sources.",
      'An animated input becomes a cubemap only with frames "first".',
      "maxSize, width, height, fit and powerOfTwo work for PNG, JPEG, TIFF, GIF, WebP, AVIF and JPEG XL sources. EXR, Radiance and existing textures are refused.",
      "Colour is resized in linear light, unless colorSpace is linear (normal maps and masks are).",
      "A panorama cubemap source may use maxSize but not width, height, fit or powerOfTwo; cross and strip sources may use none of them.",
      "The resized texture may not pass maxTargetDimension on a side or maxTargetPixels in all, and when you resize, the source may not pass maxSourcePixels (all animation frames together). Checked before the job decodes.",
      "A resized or rounded BC texture whose sides are not multiples of 4 gets a warning, not padding.",
    ],
    limits: {
      maxTargetDimension: MAX_TARGET_DIMENSION,
      maxTargetPixels: MAX_TARGET_PIXELS,
      maxSourcePixels: MAX_SOURCE_PIXELS,
      maxCubemapFaceSize: MAX_CUBEMAP_FACE_SIZE,
      maxFrames: MAX_FRAMES,
      maxOutputs: MAX_OUTPUTS,
      maxUploadBytes: MAX_UPLOAD_BYTES,
      partSize: PART_SIZE,
    },
  };
}
