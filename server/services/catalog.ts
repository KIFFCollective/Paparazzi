import { MAX_SOURCE_PIXELS, MAX_TARGET_DIMENSION, MAX_TARGET_PIXELS } from "./constants.ts";
import { FORMATS, UNAVAILABLE_FORMATS, supercompressionChoices } from "./formats.ts";
import {
  ALPHA_MODES,
  COLOR_SPACES,
  CUBEMAP_LAYOUTS,
  FRAME_MODES,
  MAX_FRAMES,
  MAX_UPLOAD_BYTES,
  MIP_FILTERS,
  QUALITIES,
} from "./options.ts";
import { FITS, POWER_OF_TWO_METHODS, POWER_OF_TWO_MODES } from "./prepare.ts";
import { PART_SIZE } from "./multipart.ts";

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
    },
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
    rules: [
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
      maxFrames: MAX_FRAMES,
      maxUploadBytes: MAX_UPLOAD_BYTES,
      partSize: PART_SIZE,
    },
  };
}
