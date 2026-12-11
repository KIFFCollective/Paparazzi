// Splits an uncompressed cubemap DDS into six 2D DDS files, one per face.
//
// Why: basisu encodes ASTC HDR cubemaps from six separate 2D images, but only ctt can
// turn a panorama, cross or strip into cubemap faces, and ctt writes them as one
// cubemap DDS, which basisu rejects ("Unsupported DDS texture type"). This bridges the
// two (docs/SPEC.md 3.3, decision 2026-11-06).
//
// Scope is deliberately narrow: DX10 header, one cube, one mip level, an uncompressed
// format whose size per pixel we know. Anything else is rejected with a clear error.
// Pure function with no I/O, unit tested in test/cubemap-dds.test.ts.

const MAGIC = 0x20534444; // "DDS "
const HEADER_BYTES = 4 + 124; // magic + DDS_HEADER
const DX10_BYTES = 20; // DDS_HEADER_DXT10
const FOURCC_DX10 = 0x30315844; // "DX10"

const DDSD_MIPMAPCOUNT = 0x20000;
const DDSCAPS_COMPLEX = 0x8;
const DDSCAPS_MIPMAP = 0x400000;
const DDS_RESOURCE_MISC_TEXTURECUBE = 0x4;
const D3D10_RESOURCE_DIMENSION_TEXTURE2D = 3;

/** Bytes per pixel for the DXGI formats ctt writes for HDR faces. */
const BYTES_PER_PIXEL: Record<number, number> = {
  2: 16, // R32G32B32A32_FLOAT
  10: 8, // R16G16B16A16_FLOAT
};

// Byte offsets inside the file (magic included).
const OFFSET = {
  magic: 0,
  flags: 8,
  height: 12,
  width: 16,
  mipCount: 28,
  fourCC: 84,
  caps: 108,
  caps2: 112,
  dxgiFormat: 128,
  resourceDimension: 132,
  miscFlag: 136,
  arraySize: 140,
} as const;

export type CubemapFaces = {
  width: number;
  height: number;
  /** Six complete 2D DDS files in +X, -X, +Y, -Y, +Z, -Z order. */
  faces: Uint8Array[];
};

export function splitCubemapDds(file: Uint8Array): CubemapFaces {
  if (file.byteLength < HEADER_BYTES + DX10_BYTES) {
    throw new Error("File is too small to be a DX10 DDS.");
  }
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const u32 = (offset: number) => view.getUint32(offset, true);

  if (u32(OFFSET.magic) !== MAGIC) {
    throw new Error("Not a DDS file.");
  }
  if (u32(OFFSET.fourCC) !== FOURCC_DX10) {
    throw new Error("Only DDS files with a DX10 header are supported.");
  }
  if ((u32(OFFSET.miscFlag) & DDS_RESOURCE_MISC_TEXTURECUBE) === 0) {
    throw new Error("DDS is not a cubemap.");
  }
  if (u32(OFFSET.arraySize) !== 1) {
    throw new Error("Cubemap arrays are not supported; expected exactly one cube.");
  }
  const mipCount = u32(OFFSET.mipCount);
  if (mipCount > 1) {
    throw new Error("Cubemaps with mipmaps are not supported; basisu generates its own.");
  }
  const format = u32(OFFSET.dxgiFormat);
  const bytesPerPixel = BYTES_PER_PIXEL[format];
  if (bytesPerPixel === undefined) {
    throw new Error(`Unsupported DXGI format ${format}; expected an uncompressed float format.`);
  }

  const width = u32(OFFSET.width);
  const height = u32(OFFSET.height);
  const faceBytes = width * height * bytesPerPixel;
  const dataStart = HEADER_BYTES + DX10_BYTES;
  if (file.byteLength !== dataStart + 6 * faceBytes) {
    throw new Error(
      `Unexpected size: ${file.byteLength} bytes, expected ${dataStart + 6 * faceBytes} for six ${width}x${height} faces.`,
    );
  }

  const header = faceHeader(file.subarray(0, dataStart));
  const faces = Array.from({ length: 6 }, (_, i) => {
    const face = new Uint8Array(dataStart + faceBytes);
    face.set(header, 0);
    face.set(file.subarray(dataStart + i * faceBytes, dataStart + (i + 1) * faceBytes), dataStart);
    return face;
  });
  return { width, height, faces };
}

/** Copies the cubemap header and turns it into a plain single-mip 2D texture header. */
function faceHeader(cubeHeader: Uint8Array): Uint8Array {
  // A real copy with its own memory. slice() on a Node Buffer only makes a view, and a
  // small file sits at an offset inside Node's shared Buffer pool, so writing through
  // header.buffer would miss the header altogether.
  const header = new Uint8Array(cubeHeader);
  const view = new DataView(header.buffer);
  const set = (offset: number, value: number) => view.setUint32(offset, value >>> 0, true);
  const get = (offset: number) => view.getUint32(offset, true);

  set(OFFSET.flags, get(OFFSET.flags) & ~DDSD_MIPMAPCOUNT);
  set(OFFSET.mipCount, 1);
  set(OFFSET.caps, get(OFFSET.caps) & ~(DDSCAPS_COMPLEX | DDSCAPS_MIPMAP));
  set(OFFSET.caps2, 0); // no cubemap face flags
  set(OFFSET.resourceDimension, D3D10_RESOURCE_DIMENSION_TEXTURE2D);
  set(OFFSET.miscFlag, get(OFFSET.miscFlag) & ~DDS_RESOURCE_MISC_TEXTURECUBE);
  set(OFFSET.arraySize, 1);
  return header;
}
