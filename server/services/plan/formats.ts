// Every output format the service writes, with the facts validation and routing need.
// One list feeds validation (options.ts), routing (routing.ts) and GET /api/formats.
//
// Format IDs are ctt's names where ctt writes the format, so they can be passed to
// `ctt -f` unchanged. The three basisu formats use our own names.
// Checked against ctt 0.6.1 and basisu 2.50.0 in the converter image (2026-11-06).

export type Container = "dds" | "ktx2";
export type Tool = "ctt" | "basisu";

/**
 * What a format holds. `sdr` and `hdr` formats need a source of the same range (SPEC
 * 3.4); `uncompressed` formats accept either.
 */
export type FormatRange = "sdr" | "hdr" | "uncompressed";

export type FormatInfo = {
  id: string;
  tool: Tool;
  range: FormatRange;
  containers: readonly Container[];
  description: string;
};

const BOTH: readonly Container[] = ["dds", "ktx2"];
const KTX2_ONLY: readonly Container[] = ["ktx2"];

/** The 14 ASTC block sizes. */
const ASTC_BLOCKS = [
  "4x4",
  "5x4",
  "5x5",
  "6x5",
  "6x6",
  "8x5",
  "8x6",
  "8x8",
  "10x5",
  "10x6",
  "10x8",
  "10x10",
  "12x10",
  "12x12",
] as const;

const UNCOMPRESSED = [
  "rgba8unorm",
  "bgra8unorm",
  "r8unorm",
  "rg8unorm",
  "r16unorm",
  "rgba16unorm",
  "r16float",
  "rg16float",
  "rgba16float",
  "rgba32float",
  "rg11b10ufloat",
  "rgb9e5ufloat",
] as const;

function ctt(
  id: string,
  range: FormatRange,
  containers: readonly Container[],
  description: string,
): FormatInfo {
  return { id, tool: "ctt", range, containers, description };
}

export const FORMATS: readonly FormatInfo[] = [
  ctt("bc1", "sdr", BOTH, "BC1 (DXT1): RGB, 4 bpp (alpha is not kept)"),
  ctt("bc2", "sdr", BOTH, "BC2 (DXT3): RGB plus explicit 4-bit alpha, 8 bpp"),
  ctt("bc3", "sdr", BOTH, "BC3 (DXT5): RGBA, 8 bpp"),
  ctt("bc4", "sdr", BOTH, "BC4 unsigned: one channel, 4 bpp (masks)"),
  ctt("bc4s", "sdr", BOTH, "BC4 signed: one channel, 4 bpp (a 0..1 source is stored as -1..1)"),
  ctt("bc5", "sdr", BOTH, "BC5 unsigned: two channels, 8 bpp (normal maps)"),
  ctt(
    "bc5s",
    "sdr",
    BOTH,
    "BC5 signed: two channels, 8 bpp (signed normal maps; a 0..1 source is stored as -1..1)",
  ),
  ctt("bc7", "sdr", BOTH, "BC7: high-quality RGBA, 8 bpp"),
  ctt("bc6h", "hdr", BOTH, "BC6H unsigned float: HDR RGB, 8 bpp"),
  ctt(
    "bc6hsf",
    "hdr",
    BOTH,
    "BC6H signed float: HDR RGB, 8 bpp (AMD encoder, much less accurate than bc6h; only for negative values)",
  ),
  ctt("etc1", "sdr", KTX2_ONLY, "ETC1: RGB, 4 bpp"),
  ctt("etc2_rgb", "sdr", KTX2_ONLY, "ETC2 RGB, 4 bpp"),
  ctt("etc2_rgba", "sdr", KTX2_ONLY, "ETC2 RGBA, 8 bpp"),
  ctt("eac_r", "sdr", KTX2_ONLY, "EAC R11: one channel, 4 bpp"),
  ctt("eac_rg", "sdr", KTX2_ONLY, "EAC RG11: two channels, 8 bpp"),
  ...ASTC_BLOCKS.map((block) => ctt(`astc_${block}`, "sdr", KTX2_ONLY, `ASTC LDR ${block}`)),
  ...UNCOMPRESSED.map((id) => ctt(id, "uncompressed", BOTH, `Uncompressed ${id}`)),
  {
    id: "astc_hdr_4x4",
    tool: "basisu",
    range: "hdr",
    containers: KTX2_ONLY,
    description: "ASTC HDR 4x4 (UASTC HDR 4x4 from basisu): HDR RGB, 8 bpp",
  },
  {
    id: "astc_hdr_6x6",
    tool: "basisu",
    range: "hdr",
    containers: KTX2_ONLY,
    description: "ASTC HDR 6x6 (RDO, from basisu): HDR RGB, 3.56 bpp",
  },
  {
    id: "uastc_hdr_6x6",
    tool: "basisu",
    range: "hdr",
    containers: KTX2_ONLY,
    description: "UASTC HDR 6x6 intermediate: supercompressed, transcoded at load time",
  },
];

export const FORMAT_IDS = FORMATS.map((format) => format.id);

/**
 * Formats people may ask for that v1 does not write, with the reason. Validation
 * answers these with the reason instead of a bare "unknown format".
 */
export const UNAVAILABLE_FORMATS: Readonly<Record<string, string>> = {
  etc2_rgb_a1: "ETC2 RGB A1 (punch-through) has no encoder in ctt 0.6.1.",
  etc1s: "Basis Universal outputs are planned for a later release (M2).",
  uastc: "Basis Universal outputs are planned for a later release (M2).",
  uastc_ldr: "Basis Universal outputs are planned for a later release (M2).",
  xuastc: "Basis Universal outputs are planned for a later release (M2).",
};

/** Formats that hold values from -1 to 1, read from a 0..1 source as value * 2 - 1. */
export function isSignedFormat(id: string): boolean {
  return id === "bc4s" || id === "bc5s";
}

export function findFormat(id: string): FormatInfo | undefined {
  return FORMATS.find((format) => format.id === id);
}

/** KTX2 supercompression each tool can apply. basisu's 6x6 intermediate has its own. */
export function supercompressionChoices(format: FormatInfo): readonly string[] {
  if (format.id === "uastc_hdr_6x6") return ["none"];
  return format.tool === "basisu" ? ["none", "zstd"] : ["none", "zstd", "zlib"];
}

/** Formats that store fewer than four channels, by how many they keep. */
const STORED_CHANNELS: Readonly<Record<string, number>> = {
  bc4: 1,
  bc4s: 1,
  eac_r: 1,
  r8unorm: 1,
  r16unorm: 1,
  r16float: 1,
  bc5: 2,
  bc5s: 2,
  eac_rg: 2,
  rg8unorm: 2,
  rg16float: 2,
  bc6h: 3,
  bc6hsf: 3,
  etc1: 3,
  etc2_rgb: 3,
  rg11b10ufloat: 3,
  rgb9e5ufloat: 3,
};

/** How many channels a format stores: 4 unless it is listed above. */
export function storedChannels(format: FormatInfo): number {
  return STORED_CHANNELS[format.id] ?? 4;
}

/** Bytes per pixel of the uncompressed formats. */
const UNCOMPRESSED_BYTES: Readonly<Record<(typeof UNCOMPRESSED)[number], number>> = {
  rgba8unorm: 4,
  bgra8unorm: 4,
  r8unorm: 1,
  rg8unorm: 2,
  r16unorm: 2,
  rgba16unorm: 8,
  r16float: 2,
  rg16float: 4,
  rgba16float: 8,
  rgba32float: 16,
  rg11b10ufloat: 4,
  rgb9e5ufloat: 4,
};

/**
 * The most bytes a pixel takes in the written file, before any supercompression, for the
 * cost of compressing that file (cost.ts).
 */
export function bytesPerPixel(formatId: string): number {
  if (formatId in UNCOMPRESSED_BYTES) {
    return UNCOMPRESSED_BYTES[formatId as keyof typeof UNCOMPRESSED_BYTES];
  }
  // An ASTC block is 16 bytes whatever its size.
  const astc = formatId.match(/(\d+)x(\d+)$/);
  if (astc) return 16 / (Number(astc[1]) * Number(astc[2]));
  const halfByte = ["bc1", "bc4", "bc4s", "etc1", "etc2_rgb", "eac_r"];
  return halfByte.includes(formatId) ? 0.5 : 1;
}
