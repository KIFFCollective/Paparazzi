// Small deterministic test images, written byte by byte so that no image tool decides
// what is in them. Used by scripts/golden-inputs.ts and scripts/quality-probes.ts.

import { crc32, deflateSync } from "node:zlib";

/** Returns the channels of the pixel at (x, y): 0..255 for 8-bit files, linear for float. */
export type Pixel = (x: number, y: number) => number[];

/** An 8-bit RGBA PNG. */
export function png(width: number, height: number, pixel: Pixel): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height); // each row starts with filter 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = pixel(x, y);
      rows.set([r, g, b, a], y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits per channel, RGBA
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}

/** An uncompressed scanline OpenEXR file with 32-bit float B, G and R channels. */
export function exr(width: number, height: number, pixel: Pixel): Buffer {
  const int = (...values: number[]) => Buffer.from(Int32Array.from(values).buffer);
  const float = (...values: number[]) => Buffer.from(Float32Array.from(values).buffer);
  const text = (value: string) => Buffer.from(`${value}\0`, "latin1");
  const attribute = (name: string, type: string, value: Buffer) =>
    Buffer.concat([text(name), text(type), int(value.length), value]);

  const channels = ["B", "G", "R"].map((name) => Buffer.concat([text(name), int(2, 0, 1, 1)])); // 2 = FLOAT
  const window = int(0, 0, width - 1, height - 1);
  const header = Buffer.concat([
    int(20000630, 2), // magic number and version
    attribute("channels", "chlist", Buffer.concat([...channels, Buffer.alloc(1)])),
    attribute("compression", "compression", Buffer.from([0])),
    attribute("dataWindow", "box2i", window),
    attribute("displayWindow", "box2i", window),
    attribute("lineOrder", "lineOrder", Buffer.from([0])),
    attribute("pixelAspectRatio", "float", float(1)),
    attribute("screenWindowCenter", "v2f", float(0, 0)),
    attribute("screenWindowWidth", "float", float(1)),
    Buffer.alloc(1),
  ]);

  const lineBytes = width * 12;
  const offsets = Buffer.alloc(height * 8);
  const lines = Array.from({ length: height }, (_, y) => {
    offsets.writeBigUInt64LE(BigInt(header.length + offsets.length + y * (8 + lineBytes)), y * 8);
    const values = new Float32Array(width * 3);
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      values[x] = b;
      values[width + x] = g;
      values[width * 2 + x] = r;
    }
    return Buffer.concat([int(y, lineBytes), Buffer.from(values.buffer)]);
  });
  return Buffer.concat([header, offsets, ...lines]);
}

/** A Radiance file with uncompressed RGBE pixels. */
export function radiance(width: number, height: number, pixel: Pixel): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = pixel(x, y).slice(0, 3);
      const max = Math.max(...rgb);
      if (max <= 0) continue;
      const exponent = Math.floor(Math.log2(max)) + 1;
      const scale = 256 / 2 ** exponent;
      data.set([...rgb.map((v) => Math.floor(v * scale)), exponent + 128], (y * width + x) * 4);
    }
  }
  const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  return Buffer.concat([Buffer.from(header, "latin1"), data]);
}

/** A 24-bit BMP. Rows are stored bottom-up, padded to 4 bytes. */
export function bmp(width: number, height: number, pixel: Pixel): Buffer {
  const rowBytes = Math.ceil((width * 3) / 4) * 4;
  const file = Buffer.alloc(54 + rowBytes * height);
  file.write("BM", 0, "latin1");
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  file.writeUInt32LE(rowBytes * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      file.set([b, g, r], 54 + (height - 1 - y) * rowBytes + x * 3);
    }
  }
  return file;
}

/** The same pseudo-random byte for the same (x, y, seed) on every machine. */
export function noise(x: number, y: number, seed = 0): number {
  let h = Math.imul(x + 1, 0x27d4eb2d) ^ Math.imul(y + 1, 0x165667b1) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h >>> 8) & 255;
}
