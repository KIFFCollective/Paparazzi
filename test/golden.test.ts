import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import { GOLDEN_CASES, isUnstable } from "../scripts/golden-cases.ts";
import {
  type GoldenEntry,
  compareDigests,
  compareWithVariants,
  digestTexture,
  isNewData,
  mostCommon,
} from "../scripts/golden-texture.ts";

// The corpus itself needs Docker (node scripts/golden.ts). These tests cover what can be
// checked without it: the comparison, and that cases, inputs and manifest agree.

/** A one-level KTX2 file, as small as the reader accepts. */
function ktx2(data: Buffer, options: { writer?: string; scheme?: number } = {}): Buffer {
  const entry = Buffer.from(`KTXwriter\0${options.writer ?? "ctt 1"}\0`, "latin1");
  const kv = Buffer.alloc(4 + Math.ceil(entry.length / 4) * 4);
  kv.writeUInt32LE(entry.length, 0);
  entry.copy(kv, 4);
  const stored = options.scheme === 3 ? deflateSync(data) : data;
  const header = Buffer.alloc(104); // 80 bytes of header and one level index entry
  header.write("\xabKTX 20\xbb\r\n\x1a\n", "latin1");
  header.writeUInt32LE(145, 12); // vkFormat
  header.writeUInt32LE(4, 20);
  header.writeUInt32LE(4, 24);
  header.writeUInt32LE(1, 36); // faces
  header.writeUInt32LE(1, 40); // levels
  header.writeUInt32LE(options.scheme ?? 0, 44);
  header.writeUInt32LE(104, 56);
  header.writeUInt32LE(kv.length, 60);
  header.writeBigUInt64LE(BigInt(104 + kv.length), 80);
  header.writeBigUInt64LE(BigInt(stored.length), 88);
  return Buffer.concat([header, kv, stored]);
}

const blocks = Buffer.alloc(16, 7);

describe("golden texture comparison", () => {
  it("ignores the writer's name, which changes with every tool upgrade", () => {
    const upgraded = digestTexture(ktx2(blocks, { writer: "ctt 2.0.0-longer" }));
    expect(compareDigests(digestTexture(ktx2(blocks)), upgraded)).toEqual([]);
  });

  it("fails on a single changed byte of texture data", () => {
    const changed = Buffer.from(blocks);
    changed[3] ^= 1;
    expect(compareDigests(digestTexture(ktx2(blocks)), digestTexture(ktx2(changed)))).toEqual([
      "texture data differs in level(s) 0 of 1",
    ]);
  });

  it("compares the data under the supercompression, and reports the scheme", () => {
    const plain = digestTexture(ktx2(blocks));
    const zlib = digestTexture(ktx2(blocks, { scheme: 3 }));
    expect(zlib.data).toEqual(plain.data);
    expect(compareDigests(plain, zlib)[0]).toMatch(/^header:/);
  });
});

describe("golden CPU variants", () => {
  const golden: GoldenEntry = {
    header: "dds 64x64",
    data: ["avx512"],
    variants: [{ cpu: "AMD EPYC 7763 64-Core Processor", data: ["avx2"] }],
  };

  it("accepts data that exactly matches a recorded variant", () => {
    expect(compareWithVariants(golden, { header: "dds 64x64", data: ["avx2"] })).toEqual([]);
    expect(isNewData(golden, { header: "dds 64x64", data: ["avx2"] })).toBe(false);
  });

  it("fails on data that matches neither the golden data nor a variant", () => {
    expect(compareWithVariants(golden, { header: "dds 64x64", data: ["other"] })).toEqual([
      "texture data differs in level(s) 0 of 1",
    ]);
    expect(isNewData(golden, { header: "dds 64x64", data: ["other"] })).toBe(true);
  });

  it("never accepts a changed header, even with variant data", () => {
    expect(compareWithVariants(golden, { header: "dds 32x32", data: ["avx2"] })).toEqual([
      'header: expected "dds 64x64", got "dds 32x32"',
      "texture data differs in level(s) 0 of 1",
    ]);
  });
});

describe("golden unstable cases", () => {
  const digest = (data: string) => ({ header: "ktx2 test", data: [data] });

  it("covers only the ETC1 encoder's cases", () => {
    const names = GOLDEN_CASES.filter(isUnstable).map((golden) => golden.name);
    expect(names).toEqual(["format-etc1", "format-etc2_rgb"]);
  });

  it("records the data most runs produced", () => {
    const runs = ["a", "b", "a", "c", "a"].map(digest);
    expect(mostCommon(runs)).toEqual(digest("a"));
  });

  it("refuses to pick when two results came up equally often", () => {
    const runs = ["a", "b", "a", "b", "c"].map(digest);
    expect(() => mostCommon(runs)).toThrow(/no output came up more often/);
  });
});

describe("golden manifest", () => {
  const manifest = JSON.parse(readFileSync("test/golden/manifest.json", "utf8")) as {
    cases: Record<string, unknown>;
  };

  it("has exactly one entry per case, and case names are unique", () => {
    const names = GOLDEN_CASES.map((golden) => golden.name);
    expect(new Set(names).size).toBe(names.length);
    expect(Object.keys(manifest.cases).sort()).toEqual([...names].sort());
  });

  it("has every input committed", () => {
    for (const golden of GOLDEN_CASES) {
      expect(() => readFileSync(`test/golden/inputs/${golden.input}`)).not.toThrow();
    }
  });
});
