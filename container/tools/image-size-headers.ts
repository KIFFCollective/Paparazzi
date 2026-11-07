// Reads width, height and layer count from the headers of the input kinds that
// vipsheader cannot read for us: BMP, OpenEXR, Radiance HDR, DDS and KTX2 (libvips
// blocks its EXR, Radiance and BMP loaders as untrusted, and has no DDS or KTX2 loader).
//
// Runs inside the sandbox (image-size.ts), because the bytes are untrusted. Every read
// is bounds-checked; anything unexpected throws with a short reason.
//
// Plain functions with no I/O, unit tested in test/image-size.test.ts.

export type ImageSize = { width: number; height: number; layers: number };

export type SizedKind = "bmp" | "exr" | "radiance" | "dds" | "ktx2";

export const SIZED_KINDS: readonly SizedKind[] = ["bmp", "exr", "radiance", "dds", "ktx2"];

/** Generous upper bound on one side. Anything larger is a broken or hostile header. */
const MAX_SIDE = 1 << 20;

export function readImageSize(kind: SizedKind, head: Uint8Array): ImageSize {
  switch (kind) {
    case "bmp":
      return checked(readBmp(head));
    case "exr":
      return checked(readExr(head));
    case "radiance":
      return checked(readRadiance(head));
    case "dds":
      return checked(readDds(head));
    case "ktx2":
      return checked(readKtx2(head));
  }
}

function checked(size: ImageSize): ImageSize {
  const sides = [size.width, size.height];
  if (sides.some((side) => !Number.isInteger(side) || side < 1 || side > MAX_SIDE)) {
    throw new Error(`Implausible image size ${size.width}x${size.height}.`);
  }
  if (!Number.isInteger(size.layers) || size.layers < 1 || size.layers > 6 * 2048) {
    throw new Error(`Implausible layer count ${size.layers}.`);
  }
  return size;
}

// --- Byte helpers ------------------------------------------------------------------

function view(head: Uint8Array): DataView {
  return new DataView(head.buffer, head.byteOffset, head.byteLength);
}

function need(head: Uint8Array, bytes: number, what: string): void {
  if (head.byteLength < bytes) throw new Error(`The ${what} header is truncated.`);
}

// --- BMP ---------------------------------------------------------------------------

function readBmp(head: Uint8Array): ImageSize {
  need(head, 26, "BMP");
  const data = view(head);
  const infoSize = data.getUint32(14, true);
  if (infoSize === 12) {
    // BITMAPCOREHEADER (OS/2): 16-bit sides.
    return { width: data.getUint16(18, true), height: data.getUint16(20, true), layers: 1 };
  }
  // BITMAPINFOHEADER and later: signed 32-bit sides; a negative height means top-down.
  return {
    width: data.getInt32(18, true),
    height: Math.abs(data.getInt32(22, true)),
    layers: 1,
  };
}

// --- OpenEXR -----------------------------------------------------------------------

/**
 * Walks the attribute list of the first header (name, type, size, value) until it
 * finds `dataWindow`, a box2i of four int32 values: xMin, yMin, xMax, yMax.
 */
function readExr(head: Uint8Array): ImageSize {
  need(head, 8, "EXR");
  const data = view(head);
  if (data.getUint32(0, true) !== 0x01312f76) throw new Error("Not an OpenEXR file.");

  let offset = 8;
  for (;;) {
    const name = readCString(head, offset);
    offset = name.next;
    if (name.text === "") break; // end of the first header
    const type = readCString(head, offset);
    offset = type.next;
    need(head, offset + 4, "EXR");
    const size = data.getUint32(offset, true);
    offset += 4;
    need(head, offset + size, "EXR");
    if (name.text === "dataWindow" && type.text === "box2i" && size === 16) {
      const xMin = data.getInt32(offset, true);
      const yMin = data.getInt32(offset + 4, true);
      const xMax = data.getInt32(offset + 8, true);
      const yMax = data.getInt32(offset + 12, true);
      return { width: xMax - xMin + 1, height: yMax - yMin + 1, layers: 1 };
    }
    offset += size;
  }
  throw new Error("The EXR header has no dataWindow.");
}

/** A NUL-terminated string of at most 255 bytes (EXR names allow 255 with long names). */
function readCString(head: Uint8Array, offset: number): { text: string; next: number } {
  const end = head.indexOf(0, offset);
  if (end < 0 || end - offset > 255) throw new Error("The EXR header is truncated.");
  return { text: new TextDecoder().decode(head.subarray(offset, end)), next: end + 1 };
}

// --- Radiance HDR ------------------------------------------------------------------

/**
 * Text lines up to an empty line, then the resolution line, for example `-Y 512 +X 1024`.
 * The axis named first is the one that runs slowest; Y first is the usual layout.
 */
function readRadiance(head: Uint8Array): ImageSize {
  const text = new TextDecoder("latin1").decode(head);
  const lines = text.split("\n");
  if (!lines[0]?.startsWith("#?")) throw new Error("Not a Radiance HDR file.");
  const blank = lines.findIndex((line, i) => i > 0 && line.trim() === "");
  const resolution = blank > 0 ? lines[blank + 1] : undefined;
  // Writers pad the numbers (libvips writes `-Y      512 +X      512`), so allow any spacing.
  const match = resolution?.trim().match(/^[+-]([XY])\s+(\d+)\s+[+-]([XY])\s+(\d+)$/);
  if (!match || match[1] === match[3]) {
    throw new Error("The Radiance header has no resolution line.");
  }
  const first = Number(match[2]);
  const second = Number(match[4]);
  return match[1] === "Y"
    ? { width: second, height: first, layers: 1 }
    : { width: first, height: second, layers: 1 };
}

// --- DDS ---------------------------------------------------------------------------

const DDSCAPS2_CUBEMAP = 0x200;
const DX10_FOURCC = 0x30315844; // "DX10"
const DX10_MISC_TEXTURECUBE = 0x4;

function readDds(head: Uint8Array): ImageSize {
  need(head, 128, "DDS");
  const data = view(head);
  if (data.getUint32(0, true) !== 0x20534444) throw new Error("Not a DDS file.");
  const height = data.getUint32(12, true);
  const width = data.getUint32(16, true);

  if (data.getUint32(84, true) === DX10_FOURCC) {
    need(head, 148, "DDS");
    const isCube = (data.getUint32(136, true) & DX10_MISC_TEXTURECUBE) !== 0;
    const arraySize = Math.max(1, data.getUint32(140, true));
    return { width, height, layers: arraySize * (isCube ? 6 : 1) };
  }
  const isCube = (data.getUint32(112, true) & DDSCAPS2_CUBEMAP) !== 0;
  return { width, height, layers: isCube ? 6 : 1 };
}

// --- KTX2 --------------------------------------------------------------------------

const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

function readKtx2(head: Uint8Array): ImageSize {
  need(head, 48, "KTX2");
  if (!KTX2_IDENTIFIER.every((byte, i) => head[i] === byte)) throw new Error("Not a KTX2 file.");
  const data = view(head);
  const width = data.getUint32(20, true);
  // A height of 0 means a 1D texture: one row.
  const height = Math.max(1, data.getUint32(24, true));
  const layerCount = Math.max(1, data.getUint32(32, true));
  const faceCount = data.getUint32(36, true);
  if (faceCount !== 1 && faceCount !== 6)
    throw new Error(`Unexpected KTX2 face count ${faceCount}.`);
  return { width, height, layers: layerCount * faceCount };
}
