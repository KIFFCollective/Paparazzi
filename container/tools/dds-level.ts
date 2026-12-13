// Takes one mip level of one image out of a DDS file, for the preview (docs/SPEC.md 7.3).
//
// Why: basisu is the only tool in the image that decodes our block formats, and it decodes
// every level of every layer into every format it knows. Giving it one small level keeps
// that to a moment, and shows the blocks the encoder wrote, unchanged.
//
// Scope is deliberately narrow: DX10 header, the formats basisu decodes, the first layer
// or face. Pure functions with no I/O, unit tested in test/dds-level.test.ts.

const MAGIC = 0x20534444; // "DDS "
/** Magic, DDS_HEADER and DDS_HEADER_DXT10: where the first level's data starts. */
export const DDS_DATA_START = 4 + 124 + 20;
const FOURCC_DX10 = 0x30315844; // "DX10"

const DDSD_PITCH = 0x8;
const DDSD_MIPMAPCOUNT = 0x20000;
const DDSD_LINEARSIZE = 0x80000;
const DDSCAPS_COMPLEX = 0x8;
const DDSCAPS_MIPMAP = 0x400000;

/** The smallest longest side worth showing: the preview's own size. */
const WANTED_SIDE = 256;
/** A larger level is not decoded: it is only reached when a file has no mipmaps. */
export const MAX_LEVEL_SIDE = 2048;

/** DXGI format numbers: bytes per 4x4 block, or per pixel for the uncompressed ones. */
const BLOCK_BYTES: Record<number, number> = {
  ...formats([70, 71, 72], 8), // BC1
  ...formats([73, 74, 75], 16), // BC2
  ...formats([76, 77, 78], 16), // BC3
  ...formats([79, 80], 8), // BC4 unsigned
  ...formats([82, 83], 16), // BC5 unsigned
  ...formats([97, 98, 99], 16), // BC7
};
const PIXEL_BYTES: Record<number, number> = formats([27, 28, 29], 4); // R8G8B8A8

function formats(ids: number[], bytes: number): Record<number, number> {
  return Object.fromEntries(ids.map((id) => [id, bytes]));
}

// Byte offsets inside the file (magic included).
const OFFSET = {
  magic: 0,
  flags: 8,
  height: 12,
  width: 16,
  pitch: 20,
  mipCount: 28,
  fourCC: 84,
  caps: 108,
  caps2: 112,
  dxgiFormat: 128,
  miscFlag: 136,
  arraySize: 140,
} as const;

export type DdsLevel = {
  /** Where the level's data is in the file, and how long it is. */
  offset: number;
  length: number;
  /** The header of a plain 2D DDS holding only this level. */
  header: Uint8Array;
};

/**
 * Picks the smallest level of the first image that is still at least as large as the
 * preview, from the file's first DDS_DATA_START bytes.
 */
export function ddsPreviewLevel(head: Uint8Array): DdsLevel {
  if (head.byteLength < DDS_DATA_START) throw new Error("File is too small to be a DX10 DDS.");
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const u32 = (offset: number) => view.getUint32(offset, true);
  if (u32(OFFSET.magic) !== MAGIC || u32(OFFSET.fourCC) !== FOURCC_DX10) {
    throw new Error("Only DDS files with a DX10 header are supported.");
  }
  const format = u32(OFFSET.dxgiFormat);
  if (BLOCK_BYTES[format] === undefined && PIXEL_BYTES[format] === undefined) {
    throw new Error(`Unsupported DXGI format ${format}.`);
  }
  const width = u32(OFFSET.width);
  const height = u32(OFFSET.height);
  const levels = Math.max(1, Math.min(u32(OFFSET.mipCount), 32));

  let level = 0;
  let offset = DDS_DATA_START;
  while (level + 1 < levels && Math.max(width, height) >>> (level + 1) >= WANTED_SIDE) {
    offset += levelBytes(format, side(width, level), side(height, level));
    level++;
  }
  const size = { width: side(width, level), height: side(height, level) };
  if (width < 1 || height < 1 || Math.max(size.width, size.height) > MAX_LEVEL_SIDE) {
    throw new Error(`No level small enough to preview (${size.width}x${size.height}).`);
  }
  const length = levelBytes(format, size.width, size.height);
  return { offset, length, header: singleLevelHeader(head, size, format, length) };
}

function side(full: number, level: number): number {
  return Math.max(1, full >>> level);
}

function levelBytes(format: number, width: number, height: number): number {
  const block = BLOCK_BYTES[format];
  if (block === undefined) return width * height * PIXEL_BYTES[format];
  return Math.ceil(width / 4) * Math.ceil(height / 4) * block;
}

function singleLevelHeader(
  head: Uint8Array,
  size: { width: number; height: number },
  format: number,
  length: number,
): Uint8Array {
  // A real copy: slice() on a Node Buffer only makes a view (see cubemap-dds.ts).
  const header = new Uint8Array(head.subarray(0, DDS_DATA_START));
  const view = new DataView(header.buffer);
  const set = (offset: number, value: number) => view.setUint32(offset, value >>> 0, true);
  const get = (offset: number) => view.getUint32(offset, true);

  const compressed = BLOCK_BYTES[format] !== undefined;
  const flags = get(OFFSET.flags) & ~(DDSD_MIPMAPCOUNT | DDSD_PITCH | DDSD_LINEARSIZE);
  set(OFFSET.flags, flags | (compressed ? DDSD_LINEARSIZE : DDSD_PITCH));
  set(OFFSET.width, size.width);
  set(OFFSET.height, size.height);
  set(OFFSET.pitch, compressed ? length : size.width * PIXEL_BYTES[format]);
  set(OFFSET.mipCount, 1);
  set(OFFSET.caps, get(OFFSET.caps) & ~(DDSCAPS_COMPLEX | DDSCAPS_MIPMAP));
  set(OFFSET.caps2, 0); // no cubemap faces
  set(OFFSET.miscFlag, 0);
  set(OFFSET.arraySize, 1);
  return header;
}
