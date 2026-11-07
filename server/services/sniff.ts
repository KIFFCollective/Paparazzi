// Works out what kind of image an upload is from its first bytes (docs/SPEC.md 5.1).
// Input files are untrusted, so the file name and the client's content type are never
// trusted on their own. The one exception is TGA, which has no signature: the name
// decides whether the TGA header check runs at all, and the bytes still decide.
//
// Plain function with no I/O, unit tested in test/sniff.test.ts.

export const INPUT_KINDS = [
  "png",
  "jpeg",
  "tiff",
  "bmp",
  "gif",
  "webp",
  "avif",
  "jxl",
  "exr",
  "radiance",
  "dds",
  "ktx2",
] as const;

export type InputKind = (typeof INPUT_KINDS)[number];

export type DynamicRange = "sdr" | "hdr";

export type SniffResult =
  | {
      ok: true;
      kind: InputKind;
      dynamicRange: DynamicRange;
      /**
       * True when the file may hold several frames. Always true for GIF (only a full
       * read can tell), true for WebP only when its header says it is animated.
       */
      mayBeAnimated: boolean;
    }
  | { ok: false; reason: string };

/** How many leading bytes the caller should read. Covers the DDS header plus DX10. */
export const SNIFF_BYTES = 256;

export function sniffInput(head: Uint8Array, fileName: string, totalSize: number): SniffResult {
  const found = (kind: InputKind, dynamicRange: DynamicRange = "sdr", mayBeAnimated = false) =>
    ({ ok: true, kind, dynamicRange, mayBeAnimated }) as const;

  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return found("png");
  if (startsWith(head, [0xff, 0xd8, 0xff])) return found("jpeg");
  if (startsWith(head, [0x49, 0x49, 0x2a, 0x00]) || startsWith(head, [0x4d, 0x4d, 0x00, 0x2a])) {
    return found("tiff");
  }
  if (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a") {
    return found("gif", "sdr", true);
  }
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") {
    return found("webp", "sdr", webpIsAnimated(head));
  }
  if (isJpegXl(head)) return found("jxl");
  if (startsWith(head, [0x76, 0x2f, 0x31, 0x01])) return found("exr", "hdr");
  if (ascii(head, 0, 10) === "#?RADIANCE" || ascii(head, 0, 6) === "#?RGBE") {
    return found("radiance", "hdr");
  }
  if (ascii(head, 0, 4) === "DDS " && u32le(head, 4) === 124) {
    if (ddsIsCompressed(head)) return { ok: false, reason: COMPRESSED_TEXTURE_REASON };
    return found("dds", ddsIsFloat(head) ? "hdr" : "sdr");
  }
  if (startsWith(head, KTX2_IDENTIFIER)) {
    if (ktx2IsCompressed(head)) return { ok: false, reason: COMPRESSED_TEXTURE_REASON };
    return found("ktx2", ktx2IsFloat(head) ? "hdr" : "sdr");
  }
  if (startsWith(head, KTX1_IDENTIFIER)) {
    return { ok: false, reason: "KTX 1 files are not supported. Convert them to KTX2 first." };
  }
  if (ascii(head, 4, 8) === "ftyp") {
    const family = isoBrandFamily(head);
    if (family === "avif") return found("avif");
    if (family === "heic") {
      return { ok: false, reason: "HEIC is not supported yet. Convert it to PNG or AVIF first." };
    }
  }
  // BMP last among the signatures: "BM" is only two bytes, so the DIB header size is
  // checked too, to avoid calling random data a bitmap.
  if (ascii(head, 0, 2) === "BM" && BMP_DIB_HEADER_SIZES.has(u32le(head, 14))) {
    return found("bmp");
  }
  if (fileName.toLowerCase().endsWith(".tga") && looksLikeTga(head, totalSize)) {
    // Recognised so the caller gets a clear answer. No tool in the image reads TGA yet
    // (DECISIONS 2026-11-06).
    return { ok: false, reason: "TGA is not supported yet. Convert it to PNG first." };
  }
  return {
    ok: false,
    reason:
      "Unrecognised file type. Accepted: PNG, JPEG, TIFF, BMP, GIF, WebP, AVIF, JPEG XL, " +
      "EXR, Radiance HDR, DDS and KTX2.",
  };
}

// --- Signatures and header checks -------------------------------------------------

const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
const KTX1_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

/** BITMAPCOREHEADER, BITMAPINFOHEADER and its later versions. */
const BMP_DIB_HEADER_SIZES = new Set([12, 40, 52, 56, 108, 124]);

function isJpegXl(head: Uint8Array): boolean {
  const codestream = startsWith(head, [0xff, 0x0a]);
  const container = startsWith(
    head,
    [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a],
  );
  return codestream || container;
}

/** WebP files with a VP8X chunk carry an animation flag (bit 1 of the flags byte). */
function webpIsAnimated(head: Uint8Array): boolean {
  return ascii(head, 12, 16) === "VP8X" && head.length > 20 && (head[20] & 0x02) !== 0;
}

const AVIF_BRANDS = new Set(["avif", "avis"]);
const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);
const GENERIC_HEIF_BRANDS = new Set(["mif1", "msf1"]);

/**
 * Reads the brands of an ISO base media `ftyp` box. AVIF and HEIC share the generic
 * `mif1` brand, so an AVIF brand anywhere wins, and generic-only files count as HEIC.
 */
function isoBrandFamily(head: Uint8Array): "avif" | "heic" | undefined {
  const boxSize = u32be(head, 0);
  const end = Math.min(boxSize, head.length);
  const brands = [ascii(head, 8, 12)];
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    brands.push(ascii(head, offset, offset + 4));
  }
  if (brands.some((brand) => AVIF_BRANDS.has(brand))) return "avif";
  if (brands.some((brand) => HEIF_BRANDS.has(brand) || GENERIC_HEIF_BRANDS.has(brand))) {
    return "heic";
  }
  return undefined;
}

// DDS float formats. DX10 headers name a DXGI format; older files use a numeric
// D3DFORMAT code in the FourCC field. Values from the DXGI_FORMAT and D3DFORMAT
// enumerations; 2 and 10 were also checked against files ctt wrote. Compressed formats
// such as BC6H are rejected before this check (see ddsIsCompressed).
const DXGI_FLOAT_FORMATS = new Set([
  2, // R32G32B32A32_FLOAT
  6, // R32G32B32_FLOAT
  10, // R16G16B16A16_FLOAT
  16, // R32G32_FLOAT
  26, // R11G11B10_FLOAT
  34, // R16G16_FLOAT
  41, // R32_FLOAT
  54, // R16_FLOAT
  67, // R9G9B9E5_SHAREDEXP
]);
const D3DFORMAT_FLOAT_CODES = new Set([111, 112, 113, 114, 115, 116]); // R16F .. A32B32G32R32F
const DDPF_FOURCC = 0x4;

function ddsIsFloat(head: Uint8Array): boolean {
  const pixelFormatFlags = u32le(head, 80);
  if ((pixelFormatFlags & DDPF_FOURCC) === 0) return false;
  const fourCC = ascii(head, 84, 88);
  if (fourCC === "DX10") return DXGI_FLOAT_FORMATS.has(u32le(head, 128));
  return D3DFORMAT_FLOAT_CODES.has(u32le(head, 84));
}

// ctt 0.6.1 cannot decode block-compressed inputs ("passthrough: input format
// BC7_SRGB_BLOCK does not match target", tested 2026-11-06), so only uncompressed DDS
// and KTX2 files can be re-encoded. Compressed ones are rejected at upload completion.
const COMPRESSED_TEXTURE_REASON =
  "Compressed DDS and KTX2 files (BC, ETC, ASTC and similar) cannot be re-encoded yet. " +
  "Upload the original image or an uncompressed texture instead.";

/** DXGI block-compressed formats: BC1 to BC5 (70 to 84) and BC6H, BC7 (94 to 99). */
function isDxgiCompressed(format: number): boolean {
  return (format >= 70 && format <= 84) || (format >= 94 && format <= 99);
}

function ddsIsCompressed(head: Uint8Array): boolean {
  const pixelFormatFlags = u32le(head, 80);
  if ((pixelFormatFlags & DDPF_FOURCC) === 0) return false; // plain RGB(A) bit masks
  const fourCC = ascii(head, 84, 88);
  if (fourCC === "DX10") return isDxgiCompressed(u32le(head, 128));
  // Legacy files: compressed formats use four-letter codes (DXT1, ATI2, BC5U ...), while
  // uncompressed formats such as A16B16G16R16F use small numeric D3DFORMAT codes.
  return u32le(head, 84) > 255;
}

/**
 * KTX2 block-compressed formats: VK_FORMAT 131 to 184 (BC, ETC2, EAC, ASTC LDR), every
 * extension format above 1000000000 (ASTC HDR, PVRTC and others), and 0, which marks
 * Basis Universal supercompressed data.
 */
function ktx2IsCompressed(head: Uint8Array): boolean {
  const vkFormat = u32le(head, 12);
  return vkFormat === 0 || (vkFormat >= 131 && vkFormat <= 184) || vkFormat >= 1000000000;
}

// KTX2 uncompressed float formats by VkFormat. 97, 109 and 122 were checked against files
// ctt wrote. Compressed float formats (BC6H, ASTC HDR) are rejected before this check.
const VK_FLOAT_FORMATS = new Set([
  76, // R16_SFLOAT
  83, // R16G16_SFLOAT
  90, // R16G16B16_SFLOAT
  97, // R16G16B16A16_SFLOAT
  100, // R32_SFLOAT
  103, // R32G32_SFLOAT
  106, // R32G32B32_SFLOAT
  109, // R32G32B32A32_SFLOAT
  122, // B10G11R11_UFLOAT_PACK32
  123, // E5B9G9R9_UFLOAT_PACK32
]);

function ktx2IsFloat(head: Uint8Array): boolean {
  return VK_FLOAT_FORMATS.has(u32le(head, 12));
}

/**
 * Strict check of the 18-byte TGA header. Only runs for files named `.tga`, because a
 * header this loose would match plenty of other data.
 */
function looksLikeTga(head: Uint8Array, totalSize: number): boolean {
  if (head.length < 18) return false;
  const idLength = head[0];
  const colorMapType = head[1];
  const imageType = head[2];
  const colorMapLength = u16le(head, 5);
  const colorMapEntryBits = head[7];
  const width = u16le(head, 12);
  const height = u16le(head, 14);
  const bitsPerPixel = head[16];
  const descriptor = head[17];

  if (colorMapType !== 0 && colorMapType !== 1) return false;
  if (![1, 2, 3, 9, 10, 11].includes(imageType)) return false;
  if (colorMapType === 0 && colorMapLength !== 0) return false;
  if (![0, 15, 16, 24, 32].includes(colorMapEntryBits)) return false;
  if (width === 0 || height === 0) return false;
  if (![8, 15, 16, 24, 32].includes(bitsPerPixel)) return false;
  if ((descriptor & 0xc0) !== 0) return false;

  const uncompressed = imageType <= 3;
  if (uncompressed) {
    const colorMapBytes = colorMapLength * Math.ceil(colorMapEntryBits / 8);
    const pixelBytes = width * height * Math.ceil(bitsPerPixel / 8);
    if (totalSize < 18 + idLength + colorMapBytes + pixelBytes) return false;
  }
  return true;
}

// --- Byte helpers -------------------------------------------------------------------

function startsWith(head: Uint8Array, signature: number[]): boolean {
  return head.length >= signature.length && signature.every((byte, i) => head[i] === byte);
}

function ascii(head: Uint8Array, start: number, end: number): string {
  if (head.length < end) return "";
  return String.fromCharCode(...head.subarray(start, end));
}

function u16le(head: Uint8Array, offset: number): number {
  return head.length >= offset + 2 ? head[offset] | (head[offset + 1] << 8) : 0;
}

function u32le(head: Uint8Array, offset: number): number {
  if (head.length < offset + 4) return 0;
  return new DataView(head.buffer, head.byteOffset + offset, 4).getUint32(0, true);
}

function u32be(head: Uint8Array, offset: number): number {
  if (head.length < offset + 4) return 0;
  return new DataView(head.buffer, head.byteOffset + offset, 4).getUint32(0, false);
}
