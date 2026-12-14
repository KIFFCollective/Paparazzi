import { describe, expect, it } from "vite-plus/test";
import { PART_SIZE } from "../server/services/plan/limits.ts";
import { expectedPartLength, partCountFor } from "../server/services/uploads/multipart.ts";
import { parseRange } from "../server/services/results/ranges.ts";

describe("multipart part sizes", () => {
  it("uses one part for small files, all full parts but the last for big ones", () => {
    expect(partCountFor(1)).toBe(1);
    expect(partCountFor(PART_SIZE)).toBe(1);
    expect(partCountFor(PART_SIZE + 1)).toBe(2);
    expect(expectedPartLength(100, PART_SIZE, 1)).toBe(100);
    expect(expectedPartLength(PART_SIZE * 2 + 5, PART_SIZE, 1)).toBe(PART_SIZE);
    expect(expectedPartLength(PART_SIZE * 2 + 5, PART_SIZE, 3)).toBe(5);
    expect(expectedPartLength(PART_SIZE * 2, PART_SIZE, 2)).toBe(PART_SIZE);
  });
});

describe("parseRange", () => {
  const size = 1000;

  it("sends the whole file without a usable header", () => {
    expect(parseRange(undefined, size)).toBeUndefined();
    expect(parseRange("items=0-5", size)).toBeUndefined();
    expect(parseRange("bytes=0-1,5-9", size)).toBeUndefined();
    expect(parseRange("bytes=-", size)).toBeUndefined();
    expect(parseRange("bytes=50-10", size)).toBeUndefined();
  });

  it("reads closed, open and suffix ranges", () => {
    expect(parseRange("bytes=0-99", size)).toEqual({ offset: 0, length: 100 });
    expect(parseRange("bytes=900-", size)).toEqual({ offset: 900, length: 100 });
    expect(parseRange("bytes=-100", size)).toEqual({ offset: 900, length: 100 });
    expect(parseRange("bytes=-5000", size)).toEqual({ offset: 0, length: 1000 });
    expect(parseRange("bytes=990-5000", size)).toEqual({ offset: 990, length: 10 });
  });

  it("flags ranges that start past the end", () => {
    expect(parseRange("bytes=1000-", size)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", size)).toBe("unsatisfiable");
  });
});
