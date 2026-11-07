import { describe, expect, it } from "vite-plus/test";
import { readImageSize } from "../container/tools/image-size-headers.ts";

// Synthetic headers for each kind the sandbox's image-size.ts reads. The real fixtures
// (sky_1k.exr, brick_512.hdr, gradient_256.bmp, brick_512_rgba8.dds,
// sky_1k_rgba16f.ktx2) were also checked by hand on 2026-11-07.

function bytes(length: number): { file: Uint8Array; data: DataView } {
  const file = new Uint8Array(length);
  return { file, data: new DataView(file.buffer) };
}

describe("BMP", () => {
  it("reads BITMAPINFOHEADER sides and treats a negative height as top-down", () => {
    const { file, data } = bytes(54);
    file.set([0x42, 0x4d]);
    data.setUint32(14, 40, true);
    data.setInt32(18, 640, true);
    data.setInt32(22, -480, true);
    expect(readImageSize("bmp", file)).toEqual({ width: 640, height: 480, layers: 1 });
  });

  it("reads the 16-bit sides of an OS/2 core header", () => {
    const { file, data } = bytes(26);
    data.setUint32(14, 12, true);
    data.setUint16(18, 300, true);
    data.setUint16(20, 200, true);
    expect(readImageSize("bmp", file)).toEqual({ width: 300, height: 200, layers: 1 });
  });

  it("rejects a zero width", () => {
    const { file, data } = bytes(54);
    data.setUint32(14, 40, true);
    data.setInt32(22, 10, true);
    expect(() => readImageSize("bmp", file)).toThrow(/Implausible/);
  });
});

/** An EXR header: magic, version, then (name, type, size, value) attributes, then NUL. */
function exr(attributes: Array<{ name: string; type: string; value: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const parts: number[] = [0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0];
  for (const attribute of attributes) {
    parts.push(...encoder.encode(attribute.name), 0, ...encoder.encode(attribute.type), 0);
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, attribute.value.length, true);
    parts.push(...size, ...attribute.value);
  }
  parts.push(0);
  return new Uint8Array(parts);
}

function box2i(xMin: number, yMin: number, xMax: number, yMax: number): Uint8Array {
  const value = new Uint8Array(16);
  const data = new DataView(value.buffer);
  [xMin, yMin, xMax, yMax].forEach((n, i) => data.setInt32(i * 4, n, true));
  return value;
}

describe("OpenEXR", () => {
  it("finds dataWindow after other attributes", () => {
    const file = exr([
      { name: "channels", type: "chlist", value: new Uint8Array(37) },
      { name: "displayWindow", type: "box2i", value: box2i(0, 0, 99, 99) },
      { name: "dataWindow", type: "box2i", value: box2i(10, 20, 4105, 2067) },
    ]);
    expect(readImageSize("exr", file)).toEqual({ width: 4096, height: 2048, layers: 1 });
  });

  it("fails when the header ends without a dataWindow", () => {
    const file = exr([{ name: "channels", type: "chlist", value: new Uint8Array(19) }]);
    expect(() => readImageSize("exr", file)).toThrow(/no dataWindow/);
  });

  it("fails on a truncated attribute instead of reading past the end", () => {
    const file = exr([{ name: "dataWindow", type: "box2i", value: box2i(0, 0, 9, 9) }]);
    expect(() => readImageSize("exr", file.subarray(0, file.length - 10))).toThrow(/truncated/);
  });

  it("rejects the wrong magic number", () => {
    expect(() => readImageSize("exr", new Uint8Array(16))).toThrow(/Not an OpenEXR/);
  });
});

describe("Radiance HDR", () => {
  const encode = (text: string) => new TextEncoder().encode(text);

  it("reads the usual -Y h +X w layout, with the padding libvips writes", () => {
    const file = encode("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y      512 +X     1024\n");
    expect(readImageSize("radiance", file)).toEqual({ width: 1024, height: 512, layers: 1 });
  });

  it("reads a rotated +X w -Y h layout", () => {
    const file = encode("#?RGBE\n\n+X 300 -Y 200\n");
    expect(readImageSize("radiance", file)).toEqual({ width: 300, height: 200, layers: 1 });
  });

  it("fails without a resolution line", () => {
    expect(() => readImageSize("radiance", encode("#?RADIANCE\nFORMAT=x\n"))).toThrow(/resolution/);
  });
});

describe("DDS", () => {
  function dds(width: number, height: number): { file: Uint8Array; data: DataView } {
    const made = bytes(148);
    made.data.setUint32(0, 0x20534444, true);
    made.data.setUint32(12, height, true);
    made.data.setUint32(16, width, true);
    return made;
  }

  it("reads a plain 2D texture", () => {
    const { file } = dds(512, 256);
    expect(readImageSize("dds", file)).toEqual({ width: 512, height: 256, layers: 1 });
  });

  it("counts six faces for a legacy cubemap", () => {
    const { file, data } = dds(128, 128);
    data.setUint32(112, 0x200 | 0xfe00, true);
    expect(readImageSize("dds", file).layers).toBe(6);
  });

  it("multiplies array size by six for a DX10 cubemap array", () => {
    const { file, data } = dds(64, 64);
    data.setUint32(84, 0x30315844, true); // DX10
    data.setUint32(136, 0x4, true); // TEXTURECUBE
    data.setUint32(140, 3, true);
    expect(readImageSize("dds", file).layers).toBe(18);
  });
});

describe("KTX2", () => {
  function ktx2(width: number, height: number, layers: number, faces: number): Uint8Array {
    const { file, data } = bytes(80);
    file.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
    data.setUint32(20, width, true);
    data.setUint32(24, height, true);
    data.setUint32(32, layers, true);
    data.setUint32(36, faces, true);
    return file;
  }

  it("reads size, layers and faces", () => {
    expect(readImageSize("ktx2", ktx2(1024, 512, 0, 1))).toEqual({
      width: 1024,
      height: 512,
      layers: 1,
    });
    expect(readImageSize("ktx2", ktx2(256, 256, 4, 6)).layers).toBe(24);
  });

  it("treats a 1D texture as one row", () => {
    expect(readImageSize("ktx2", ktx2(256, 0, 0, 1)).height).toBe(1);
  });

  it("rejects an odd face count", () => {
    expect(() => readImageSize("ktx2", ktx2(16, 16, 0, 3))).toThrow(/face count/);
  });
});
