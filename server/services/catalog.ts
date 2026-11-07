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
    },
    rules: [
      "HDR formats need an HDR source; SDR formats need an SDR source (DDS and KTX2 sources may be re-encoded to any ctt format).",
      "astc_hdr_4x4, astc_hdr_6x6 and uastc_hdr_6x6 take EXR or Radiance HDR sources only.",
      "Supercompression needs a KTX2 container.",
      "flipY works for PNG, JPEG, TIFF, GIF, WebP, AVIF and JPEG XL sources.",
      'An animated input becomes a cubemap only with frames "first".',
    ],
    limits: { maxFrames: MAX_FRAMES, maxUploadBytes: MAX_UPLOAD_BYTES, partSize: PART_SIZE },
  };
}
