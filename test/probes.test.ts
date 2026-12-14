import { describe, expect, it } from "vite-plus/test";
import { isProbe, parseCpuInfo, tokensMatch } from "../server/services/probes/probe-checks.ts";

describe("tokensMatch", () => {
  it("accepts the exact token", () => {
    expect(tokensMatch("s3cret-token", "s3cret-token")).toBe(true);
  });

  it("rejects a different token, a prefix, a longer string and an empty string", () => {
    expect(tokensMatch("s3cret-tokem", "s3cret-token")).toBe(false);
    expect(tokensMatch("s3cret", "s3cret-token")).toBe(false);
    expect(tokensMatch("s3cret-token-extra", "s3cret-token")).toBe(false);
    expect(tokensMatch("", "s3cret-token")).toBe(false);
  });
});

describe("parseCpuInfo", () => {
  const sample = [
    "processor\t: 0",
    "model name\t: AMD EPYC 7B13",
    "flags\t\t: fpu sse sse2 ssse3 sse4_1 sse4_2 avx avx2",
    "",
    "processor\t: 1",
    "model name\t: AMD EPYC 7B13",
    "flags\t\t: fpu sse sse2 ssse3 sse4_1 sse4_2 avx avx2",
    "",
  ].join("\n");

  it("reads model, core count and SIMD flags", () => {
    expect(parseCpuInfo(sample)).toEqual({
      model: "AMD EPYC 7B13",
      cores: 2,
      sse41: true,
      avx2: true,
    });
  });

  it("reports missing flags as false and survives empty input", () => {
    expect(parseCpuInfo("processor\t: 0\nflags\t: fpu sse sse2\n")).toMatchObject({
      sse41: false,
      avx2: false,
    });
    expect(parseCpuInfo("")).toEqual({ model: "unknown", cores: 0, sse41: false, avx2: false });
  });
});

describe("isProbe", () => {
  it("knows the three probes and nothing else", () => {
    expect(isProbe("cpuinfo")).toBe(true);
    expect(isProbe("bigwrite")).toBe(true);
    expect(isProbe("rm -rf")).toBe(false);
  });
});
