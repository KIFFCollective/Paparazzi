import type { OutputSpec, Usage } from "./options.ts";
import { type Container, findFormat, supercompressionChoices } from "./formats.ts";
import { RESIZABLE_SOURCES } from "./prepare.ts";
import type { DynamicRange, InputKind } from "./sniff.ts";

// Presets: named sets of defaults for one consumer (docs/SPEC.md 3.4). A preset only
// fills fields the caller left out, and only where the value can be used for this
// request: an explicit option always wins, and a preset never turns a valid request
// into an error. resolveOutput applies it before its rules run.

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

export type Applied = { spec: OutputSpec; notes: string[] };

/** The usage a request means: an HDR source with none named gets the HDR one. */
function presetUsage(spec: OutputSpec, dynamicRange: DynamicRange): Usage {
  return spec.usage ?? (dynamicRange === "hdr" ? "hdr" : "color");
}

/**
 * The request for the preset's phone file, or a note on why there is none. Nothing for a
 * preset without phone formats, or a request that names its own format or layout.
 */
export function phoneSpec(
  request: OutputSpec,
  source: { dynamicRange: DynamicRange },
): { spec?: OutputSpec; note?: string } {
  const preset: Preset | undefined = request.preset ? PRESETS[request.preset] : undefined;
  if (!preset?.phoneFormats || request.format || request.normalLayout) return {};
  if (request.container === "dds") return {};
  const format = preset.phoneFormats[presetUsage(request, source.dynamicRange)];
  if (!format) {
    const note = `Preset ${request.preset}: there is no phone format for HDR, so none is written.`;
    return { note };
  }
  // No web loader reads a .lzma wrapper, so the phone file is never wrapped.
  const { compression, ...unwrapped } = request;
  const bare =
    compression === "lzma" ? " It is not LZMA compressed, so web loaders can read it." : "";
  return {
    spec: { ...unwrapped, format },
    note: `Preset ${request.preset}: ${format} is also written, for phones.${bare}`,
  };
}

/** The request with the preset's defaults filled in, and notes on what was left out. */
export function applyPreset(
  request: OutputSpec,
  name: PresetName,
  source: { kind: InputKind; dynamicRange: DynamicRange },
): Applied {
  const sourceKind = source.kind;
  const preset: Preset = PRESETS[name];
  const spec: OutputSpec = { ...request };
  const notes: string[] = [];
  // An HDR source with no usage named gets the HDR format: colour formats would be refused.
  const usage = presetUsage(spec, source.dynamicRange);
  if (usage === "hdr") spec.usage = usage;
  const resizable = RESIZABLE_SOURCES.includes(sourceKind);

  // A swizzle is the caller's own layout, so the preset does not add one of its own.
  if (usage === "normal" && preset.normalLayout && !spec.format && !spec.swizzle) {
    spec.normalLayout ??= preset.normalLayout;
  }
  // bc3nm picks its own format in resolveOutput.
  if (spec.normalLayout !== "bc3nm") spec.format ??= preset.formats[usage];
  const format = findFormat(spec.format ?? "bc3");
  // An unknown format gets its own error from resolveOutput.
  if (!format) return { spec, notes };

  if (spec.container === undefined && format.containers.includes(preset.container)) {
    spec.container = preset.container;
  }
  spec.mipmaps ??= preset.mipmaps;
  const ktx2 = spec.container !== "dds";
  if (preset.supercompression && ktx2 && supercompressionChoices(format).includes("zstd")) {
    spec.supercompression ??= preset.supercompression;
  }

  const sized = [spec.maxSize, spec.width, spec.height].some((value) => value !== undefined);
  if (preset.maxSize !== undefined && !sized && !spec.cubemap) {
    if (resizable) spec.maxSize = preset.maxSize;
    else notes.push(`Preset ${name}: ${sourceKind} sources cannot be resized, so none is applied.`);
  }

  if (preset.flipFormats?.includes(format.id) && spec.flipY === undefined && !spec.cubemap) {
    if (resizable) spec.flipY = true;
    else {
      notes.push(
        `Preset ${name}: ${sourceKind} sources cannot be flipped, so ${format.id} may appear upside down.`,
      );
    }
  }
  return { spec, notes };
}

/** What GET /api/presets and the MCP list_presets tool return. */
export function listPresets() {
  return {
    presets: EXPOSED_PRESET_NAMES.map((id) => {
      const { exposed: _exposed, ...preset }: Preset = PRESETS[id];
      return { id, ...preset };
    }),
    rules: [
      "Set preset on an output. Any option you set yourself overrides the preset.",
      "A preset value that cannot apply to the source or format is left out, with a note where it matters.",
      "Paparazzi does not make Resonite variant files.",
    ],
  };
}
