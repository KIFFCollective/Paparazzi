import { describe, expect, it } from "vite-plus/test";
import { sniffInput } from "../server/services/uploads/sniff.ts";

// Synthetic headers, built byte by byte from each format's specification. The DDS and
// KTX2 format codes match files ctt and basisu wrote in the converter image.

function bytes(...parts: Array<number[] | string>): Uint8Array {
  const out: number[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      for (let i = 0; i < part.length; i++) out.push(part.charCodeAt(i));
    } else out.push(...part);
  }
  return Uint8Array.from(out);
}

function zeros(count: number): number[] {
  return Array.from({ length: count }, () => 0);
}

function u32le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function u32be(value: number): number[] {
  return u32le(value).reverse();
}

/** A DDS header: magic, header size 124, pixel format flags at 80, FourCC at 84. */
function dds(options: { fourCC?: string | number; dxgi?: number; flags?: number }): Uint8Array {
  const head = new Uint8Array(148);
  head.set(bytes("DDS "), 0);
  head.set(u32le(124), 4);
  head.set(u32le(options.flags ?? 0x4), 80);
  const fourCC = options.fourCC ?? "DX10";
  head.set(typeof fourCC === "string" ? bytes(fourCC) : u32le(fourCC), 84);
  if (options.dxgi !== undefined) head.set(u32le(options.dxgi), 128);
  return head;
}

const KTX2_ID = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

function ktx2(vkFormat: number): Uint8Array {
  return bytes(KTX2_ID, u32le(vkFormat), zeros(64));
}

/** An ISO BMFF `ftyp` box with a major brand and compatible brands. */
function ftyp(major: string, ...compatible: string[]): Uint8Array {
  const size = 16 + compatible.length * 4;
  return bytes(u32be(size), "ftyp", major, [0, 0, 0, 0], ...compatible);
}

const sniff = (head: Uint8Array, name = "upload.bin", size = 1_000_000) =>
  sniffInput(head, name, size);

describe("sniffInput: signatures", () => {
  it.each([
    ["png", bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ["jpeg", bytes([0xff, 0xd8, 0xff, 0xe0])],
    ["tiff", bytes("II", [0x2a, 0x00])],
    ["tiff", bytes("MM", [0x00, 0x2a])],
    ["jxl", bytes([0xff, 0x0a])],
    ["jxl", bytes([0, 0, 0, 0x0c], "JXL ", [0x0d, 0x0a, 0x87, 0x0a])],
    ["avif", ftyp("avif", "mif1", "miaf")],
    ["avif", ftyp("mif1", "avif")],
    ["bmp", bytes("BM", zeros(12), u32le(40))],
  ])("recognises %s", (kind, head) => {
    expect(sniff(head)).toEqual({ ok: true, kind, dynamicRange: "sdr", mayBeAnimated: false });
  });

  it("recognises HDR formats as HDR", () => {
    expect(sniff(bytes([0x76, 0x2f, 0x31, 0x01]))).toMatchObject({
      kind: "exr",
      dynamicRange: "hdr",
    });
    expect(sniff(bytes("#?RADIANCE\n"))).toMatchObject({ kind: "radiance", dynamicRange: "hdr" });
    expect(sniff(bytes("#?RGBE\n"))).toMatchObject({ kind: "radiance", dynamicRange: "hdr" });
  });

  it("always treats GIF as possibly animated", () => {
    expect(sniff(bytes("GIF89a"))).toMatchObject({ kind: "gif", mayBeAnimated: true });
    expect(sniff(bytes("GIF87a"))).toMatchObject({ kind: "gif", mayBeAnimated: true });
  });

  it("reads the WebP animation flag from the VP8X chunk", () => {
    const riff = (chunk: string, flags: number) =>
      bytes("RIFF", u32le(1000), "WEBP", chunk, u32le(10), [flags, 0, 0, 0]);
    expect(sniff(riff("VP8X", 0x02))).toMatchObject({ kind: "webp", mayBeAnimated: true });
    expect(sniff(riff("VP8X", 0x10))).toMatchObject({ kind: "webp", mayBeAnimated: false });
    expect(sniff(riff("VP8 ", 0x00))).toMatchObject({ kind: "webp", mayBeAnimated: false });
  });

  it("does not take two bytes of 'BM' for a bitmap without a valid DIB header", () => {
    expect(sniff(bytes("BM", zeros(12), u32le(99))).ok).toBe(false);
  });
});

describe("sniffInput: DDS and KTX2", () => {
  it("accepts uncompressed DDS and reads its dynamic range", () => {
    expect(sniff(dds({ dxgi: 29 }))).toMatchObject({ kind: "dds", dynamicRange: "sdr" }); // RGBA8 sRGB
    expect(sniff(dds({ dxgi: 10 }))).toMatchObject({ kind: "dds", dynamicRange: "hdr" }); // RGBA16F
    expect(sniff(dds({ dxgi: 2 }))).toMatchObject({ kind: "dds", dynamicRange: "hdr" }); // RGBA32F
    expect(sniff(dds({ fourCC: 113 }))).toMatchObject({ kind: "dds", dynamicRange: "hdr" }); // legacy A16B16G16R16F
    expect(sniff(dds({ fourCC: 36 }))).toMatchObject({ kind: "dds", dynamicRange: "sdr" }); // legacy A16B16G16R16
    expect(sniff(dds({ flags: 0x41, fourCC: 0 }))).toMatchObject({
      kind: "dds",
      dynamicRange: "sdr",
    }); // RGB masks
  });

  it.each([
    ["BC7 (DX10)", dds({ dxgi: 99 })],
    ["BC1 (DX10)", dds({ dxgi: 71 })],
    ["BC6H (DX10)", dds({ dxgi: 95 })],
    ["DXT5 (legacy)", dds({ fourCC: "DXT5" })],
    ["ATI2 (legacy)", dds({ fourCC: "ATI2" })],
  ])("rejects compressed DDS: %s", (_, head) => {
    const result = sniff(head);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/cannot be re-encoded/);
  });

  it("accepts uncompressed KTX2 and reads its dynamic range", () => {
    expect(sniff(ktx2(43))).toMatchObject({ kind: "ktx2", dynamicRange: "sdr" }); // RGBA8 sRGB
    expect(sniff(ktx2(97))).toMatchObject({ kind: "ktx2", dynamicRange: "hdr" }); // RGBA16F
    expect(sniff(ktx2(109))).toMatchObject({ kind: "ktx2", dynamicRange: "hdr" }); // RGBA32F
    expect(sniff(ktx2(122))).toMatchObject({ kind: "ktx2", dynamicRange: "hdr" }); // B10G11R11
  });

  it.each([
    ["BC7", 146],
    ["BC6H", 143],
    ["ASTC 4x4 LDR", 158],
    ["ASTC HDR 4x4", 1000066000],
    ["Basis Universal", 0],
  ])("rejects compressed KTX2: %s", (_, vkFormat) => {
    expect(sniff(ktx2(vkFormat)).ok).toBe(false);
  });

  it("rejects KTX 1 with a pointer to KTX2", () => {
    const head = bytes([0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(sniff(head)).toEqual({ ok: false, reason: expect.stringMatching(/KTX2/) });
  });
});

describe("sniffInput: HEIC and TGA", () => {
  it("rejects HEIC, including files with only the generic HEIF brand", () => {
    expect(sniff(ftyp("heic", "mif1"))).toEqual({
      ok: false,
      reason: expect.stringMatching(/HEIC/),
    });
    expect(sniff(ftyp("mif1", "miaf"))).toEqual({
      ok: false,
      reason: expect.stringMatching(/HEIC/),
    });
  });

  /** An uncompressed 64x64 32-bit TGA header. */
  function tgaHeader(overrides: Partial<Record<number, number>> = {}): Uint8Array {
    const head = new Uint8Array(18);
    head[2] = 2;
    head.set([64, 0], 12);
    head.set([64, 0], 14);
    head[16] = 32;
    head[17] = 0x28;
    for (const [offset, value] of Object.entries(overrides)) head[Number(offset)] = value!;
    return head;
  }
  const tgaSize = 18 + 64 * 64 * 4;

  it("recognises a TGA named .tga and says it is not supported yet", () => {
    expect(sniffInput(tgaHeader(), "brick.TGA", tgaSize)).toEqual({
      ok: false,
      reason: expect.stringMatching(/TGA is not supported yet/),
    });
  });

  it("only runs the TGA check for .tga names", () => {
    expect(sniffInput(tgaHeader(), "brick.png", tgaSize)).toEqual({
      ok: false,
      reason: expect.stringMatching(/Unrecognised/),
    });
  });

  it("rejects TGA headers with impossible fields or too few bytes", () => {
    const unknown = { ok: false, reason: expect.stringMatching(/Unrecognised/) };
    expect(sniffInput(tgaHeader({ 2: 4 }), "a.tga", tgaSize)).toEqual(unknown); // image type
    expect(sniffInput(tgaHeader({ 16: 12 }), "a.tga", tgaSize)).toEqual(unknown); // bits per pixel
    expect(sniffInput(tgaHeader({ 12: 0 }), "a.tga", tgaSize)).toEqual(unknown); // width 0
    expect(sniffInput(tgaHeader(), "a.tga", tgaSize - 1)).toEqual(unknown); // truncated
  });
});

describe("sniffInput: unknown data", () => {
  it("rejects empty and random data with the list of accepted types", () => {
    expect(sniff(new Uint8Array())).toEqual({
      ok: false,
      reason: expect.stringMatching(/Accepted/),
    });
    expect(sniff(bytes("<html><script>"))).toEqual({
      ok: false,
      reason: expect.stringMatching(/Accepted/),
    });
  });
});
