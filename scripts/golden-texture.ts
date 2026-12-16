// Reads a DDS or KTX2 file into the parts that decide what a game engine would see: the
// header facts and the texture data. The golden corpus compares these, not whole files,
// because a file also holds things that may change without any pixel changing: the
// writer's name and version, padding, and the exact bytes zstd or zlib produced.

import { createHash } from "node:crypto";
import { inflateSync, zstdDecompressSync } from "node:zlib";

export type TextureDigest = {
  /** Header facts a loader acts on, e.g. "ktx2 vk=145 64x64 layers=0 faces=1 mips=7". */
  header: string;
  /**
   * SHA-256 of the texture data: one entry per mip level for KTX2 (supercompression
   * removed), one entry for all images of a DDS.
   */
  data: string[];
};

export type Texture = {
  header: string;
  /** Texture data per mip level (KTX2), or all images in file order (DDS). */
  levels: Buffer[];
};

/** KTX2 key/value entries that name the writing tool, so they change on every upgrade. */
const WRITER_KEYS = new Set(["KTXwriter", "KTXwriterScParams"]);

export function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function readTexture(file: Buffer): Texture {
  if (file.toString("latin1", 0, 4) === "DDS ") return readDds(file);
  if (file.toString("latin1", 1, 7) === "KTX 20") return readKtx2(file);
  throw new Error("Not a DDS or KTX2 file.");
}

export function digestTexture(file: Buffer): TextureDigest {
  const texture = readTexture(file);
  return { header: texture.header, data: texture.levels.map(sha256) };
}

/**
 * Texture data that another CPU produced from the same image. ctt picks SIMD code paths
 * at run time (AVX-512 or AVX2), and a few outputs differ by a rounding step between
 * them. docs/DECISIONS.md 2026-12-11 has the measurements.
 */
export type CpuVariant = {
  /** The CPU model that produced it, from /proc/cpuinfo. Informational. */
  cpu: string;
  data: string[];
};

/** A manifest entry: the golden digest, plus the data other CPUs produced, if any. */
export type GoldenEntry = TextureDigest & { variants?: CpuVariant[] };

function sameData(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((hash, i) => hash === b[i]);
}

/**
 * Compares with the golden digest, and accepts texture data that exactly matches a
 * recorded CPU variant. Headers never vary by CPU, so they are always compared.
 */
export function compareWithVariants(expected: GoldenEntry, actual: TextureDigest): string[] {
  const differences = compareDigests(expected, actual);
  const headerMatches = expected.header === actual.header;
  const variant = expected.variants?.find((known) => sameData(known.data, actual.data));
  return headerMatches && variant ? [] : differences;
}

/** True when the data is new: neither the golden data nor any recorded variant. */
export function isNewData(expected: GoldenEntry, actual: TextureDigest): boolean {
  const known = [expected.data, ...(expected.variants ?? []).map((variant) => variant.data)];
  return !known.some((data) => sameData(data, actual.data));
}

/** The digest that the most runs produced. Throws on a tie, which needs a person to look. */
export function mostCommon(digests: TextureDigest[]): TextureDigest {
  const counts = new Map<string, { digest: TextureDigest; count: number }>();
  for (const digest of digests) {
    const key = `${digest.header}|${digest.data.join()}`;
    const entry = counts.get(key) ?? { digest, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  const ranked = [...counts.values()].sort((a, b) => b.count - a.count);
  if (ranked.length > 1 && ranked[0].count === ranked[1].count) {
    throw new Error(`no output came up more often than the others in ${digests.length} runs`);
  }
  return ranked[0].digest;
}

/** What differs between the expected and the actual digest; empty when they match. */
export function compareDigests(expected: TextureDigest, actual: TextureDigest): string[] {
  const differences: string[] = [];
  // Exact on purpose: no numeric tolerance (docs/DECISIONS.md 2026-12-10 and 2026-12-11).
  if (expected.header !== actual.header) {
    differences.push(`header: expected "${expected.header}", got "${actual.header}"`);
  }
  const levels = Math.max(expected.data.length, actual.data.length);
  const changed = Array.from({ length: levels }, (_, i) => i).filter(
    (i) => expected.data[i] !== actual.data[i],
  );
  if (changed.length > 0) {
    differences.push(`texture data differs in level(s) ${changed.join(", ")} of ${levels}`);
  }
  return differences;
}

function readDds(file: Buffer): Texture {
  const u32 = (offset: number) => file.readUInt32LE(offset);
  const fourCc = file.toString("latin1", 84, 88);
  const facts = [
    `dds ${u32(16)}x${u32(12)}`,
    `mips=${u32(28)}`,
    `caps2=${u32(112)}`,
    `fourcc=${fourCc.replaceAll("\0", "")}`,
  ];
  let start = 128;
  if (fourCc === "DX10") {
    start = 148;
    facts.push(`dxgi=${u32(128)}`, `dim=${u32(132)}`, `misc=${u32(136)}`);
    facts.push(`array=${u32(140)}`, `alpha=${u32(144)}`);
  } else {
    // Legacy headers describe the pixel layout with a flags word and bit masks.
    facts.push(`pixel=${[80, 88, 92, 96, 100, 104].map(u32).join(",")}`);
  }
  return { header: facts.join(" "), levels: [file.subarray(start)] };
}

function readKtx2(file: Buffer): Texture {
  const u32 = (offset: number) => file.readUInt32LE(offset);
  const u64 = (offset: number) => Number(file.readBigUInt64LE(offset));
  const slice = (offset: number, length: number) => file.subarray(offset, offset + length);

  const levelCount = u32(40);
  const scheme = u32(44);
  const levels = Array.from({ length: Math.max(1, levelCount) }, (_, i) => {
    const entry = 80 + i * 24;
    const stored = slice(u64(entry), u64(entry + 8));
    if (scheme === 2) return zstdDecompressSync(stored);
    if (scheme === 3) return inflateSync(stored);
    // No supercompression, or a Basis scheme only its transcoder can undo.
    return stored;
  });
  // Global data exists only for the Basis schemes; those levels cannot be read without it.
  const global = slice(u64(64), u64(72));
  if (global.length > 0) levels.push(global);

  const facts = [
    `ktx2 vk=${u32(12)}`,
    `${u32(20)}x${u32(24)}x${u32(28)}`,
    `layers=${u32(32)}`,
    `faces=${u32(36)}`,
    `mips=${levelCount}`,
    `scheme=${scheme}`,
    // The data format descriptor holds the colour space and alpha mode.
    `dfd=${sha256(slice(u32(48), u32(52))).slice(0, 12)}`,
    ...keyValues(slice(u32(56), u32(60))),
  ];
  return { header: facts.join(" "), levels };
}

/** KTX2 key/value data: each entry is a length, "key\0value", then padding to 4 bytes. */
function keyValues(data: Buffer): string[] {
  const entries: string[] = [];
  for (let offset = 0; offset + 4 <= data.length;) {
    const length = data.readUInt32LE(offset);
    const entry = data.subarray(offset + 4, offset + 4 + length);
    const split = entry.indexOf(0);
    const key = entry.toString("utf8", 0, split);
    if (!WRITER_KEYS.has(key)) {
      const value = entry.toString("utf8", split + 1).replaceAll("\0", "");
      entries.push(`${key}=${value}`);
    }
    offset += 4 + Math.ceil(length / 4) * 4;
  }
  return entries;
}
