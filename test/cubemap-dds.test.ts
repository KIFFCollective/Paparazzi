import { describe, expect, it } from "vite-plus/test";
import { splitCubemapDds } from "../container/tools/cubemap-dds.ts";

// Builds a DX10 cubemap DDS shaped like the ones ctt writes (checked against a real
// ctt 0.6.1 file on 2026-11-06): R16G16B16A16_FLOAT, one cube, one mip level.
function makeCubemap(
  size: number,
  options: { format?: number; mips?: number; misc?: number } = {},
) {
  const bytesPerPixel = 8;
  const faceBytes = size * size * bytesPerPixel;
  const file = new Uint8Array(148 + 6 * faceBytes);
  const view = new DataView(file.buffer);
  const set = (offset: number, value: number) => view.setUint32(offset, value, true);
  set(0, 0x20534444); // "DDS "
  set(4, 124);
  set(8, 0x100f);
  set(12, size);
  set(16, size);
  set(20, size * bytesPerPixel);
  set(28, options.mips ?? 1);
  set(76, 32);
  set(80, 0x4);
  set(84, 0x30315844); // "DX10"
  set(108, 0x1008);
  set(112, 0xfe00);
  set(128, options.format ?? 10);
  set(132, 3);
  set(136, options.misc ?? 0x4);
  set(140, 1);
  // Fill each face with its own index so the split can be checked.
  for (let face = 0; face < 6; face++) {
    file.fill(face + 1, 148 + face * faceBytes, 148 + (face + 1) * faceBytes);
  }
  return file;
}

describe("splitCubemapDds", () => {
  it("cuts a cubemap into six 2D faces in order", () => {
    const { width, height, faces } = splitCubemapDds(makeCubemap(4));
    expect([width, height]).toEqual([4, 4]);
    expect(faces).toHaveLength(6);
    faces.forEach((face, i) => {
      expect(face.byteLength).toBe(148 + 4 * 4 * 8);
      expect(face[148]).toBe(i + 1);
      expect(face.at(-1)).toBe(i + 1);
    });
  });

  it("handles a Node Buffer that sits inside a larger one, as small files do", () => {
    const cube = makeCubemap(4);
    const pool = Buffer.alloc(cube.length + 64);
    pool.set(cube, 64);
    const { faces } = splitCubemapDds(pool.subarray(64));
    const view = new DataView(faces[0].buffer);
    expect(view.getUint32(112, true)).toBe(0); // the cube face flags are gone
    expect(view.getUint32(136, true)).toBe(0);
  });

  it("writes plain 2D headers: no cube flags, one mip, array size 1", () => {
    const face = splitCubemapDds(makeCubemap(4)).faces[0]!;
    const view = new DataView(face.buffer);
    const u32 = (offset: number) => view.getUint32(offset, true);
    expect(u32(0)).toBe(0x20534444);
    expect(u32(112)).toBe(0); // caps2: no cubemap face flags
    expect(u32(108) & 0x8).toBe(0); // caps: not complex
    expect(u32(28)).toBe(1); // mip count
    expect(u32(136) & 0x4).toBe(0); // DX10 misc: not a cube
    expect(u32(140)).toBe(1); // array size
    expect(u32(128)).toBe(10); // format kept
  });

  it("rejects files it does not understand", () => {
    expect(() => splitCubemapDds(new Uint8Array(10))).toThrow(/too small/);
    expect(() => splitCubemapDds(makeCubemap(4, { misc: 0 }))).toThrow(/not a cubemap/);
    expect(() => splitCubemapDds(makeCubemap(4, { mips: 3 }))).toThrow(/mipmaps/);
    expect(() => splitCubemapDds(makeCubemap(4, { format: 98 }))).toThrow(/format/);
    expect(() => splitCubemapDds(makeCubemap(4).subarray(0, 500))).toThrow(/Unexpected size/);
  });
});
