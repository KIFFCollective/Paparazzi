import type { Container } from "./formats.ts";
import type { Usage } from "./types.ts";

// The presets as data: named sets of defaults for one consumer (docs/SPEC.md 3.4).
// presets.ts applies them. They are separate so the request schema can name the presets
// without importing the code that fills requests in.

export type Preset = {
  description: string;
  /** False: defined here but refused at submit and left out of every list. */
  exposed: boolean;
  formats: Record<Usage, string>;
  container: Container;
  mipmaps: boolean;
  supercompression?: "zstd";
  /** Longest side. Applied only to sources libvips can resize, and not to cubemaps. */
  maxSize?: number;
  /** The normal map layout for usage "normal". */
  normalLayout?: "bc3nm";
  /** A second file for phones, by usage, when the caller names no format. */
  phoneFormats?: Partial<Record<Usage, string>>;
  /** Formats the engine shows upside down, so the source is flipped for them. */
  flipFormats?: readonly string[];
};

const DESKTOP_FORMATS: Record<Usage, string> = {
  color: "bc7",
  normal: "bc5",
  mask: "bc4",
  hdr: "bc6h",
};

export const PRESETS = {
  unity: {
    description:
      "DDS with mipmaps for Unity on desktop. BC7 outputs are flipped vertically, because Unity " +
      "imports BC7 DDS upside down and cannot flip it. Unity imports 2D textures and cubemaps " +
      'from DDS, not texture arrays (use frames "first" for an animation).',
    exposed: true,
    formats: DESKTOP_FORMATS,
    container: "dds",
    mipmaps: true,
    flipFormats: ["bc7"],
  },
  godot: {
    description: "DDS with mipmaps for Godot 4 on desktop. Godot loads the mipmaps as they are.",
    exposed: true,
    formats: DESKTOP_FORMATS,
    container: "dds",
    mipmaps: true,
  },
  "web-ktx2": {
    description:
      "KTX2 with mipmaps and zstd supercompression, at most 2048 pixels on the longest side, " +
      "for web loaders such as three.js KTX2Loader. With no format named it writes two files: " +
      "a BC format for desktop GPUs first, then ASTC 4x4 for phones (not for HDR). Name a " +
      "format to get that one file only. Basis Universal is not offered.",
    exposed: true,
    formats: DESKTOP_FORMATS,
    container: "ktx2",
    mipmaps: true,
    supercompression: "zstd",
    phoneFormats: { color: "astc_4x4", normal: "astc_4x4", mask: "astc_4x4" },
    // The smallest MAX_TEXTURE_SIZE a WebGL 2 device may have.
    maxSize: 2048,
  },
  // Not exposed until the Operator has tested by hand that a Resonite DDS import keeps the
  // block data and mipmaps (docs/TODO.md). Color is BC3 because the source's alpha is not
  // known at submit, so BC1 for opaque sources cannot be chosen.
  "resonite-like": {
    description: "Resonite-like formats in DDS. Paparazzi does not make Resonite variant files.",
    exposed: false,
    formats: { color: "bc3", normal: "bc3", mask: "bc4", hdr: "bc6h" },
    container: "dds",
    mipmaps: true,
    normalLayout: "bc3nm",
  },
} satisfies Record<string, Preset>;

export type PresetName = keyof typeof PRESETS;

/** The names a caller may ask for. */
export const EXPOSED_PRESET_NAMES = (Object.keys(PRESETS) as PresetName[]).filter(
  (name) => PRESETS[name].exposed,
) as ["unity", "godot", "web-ktx2"];
