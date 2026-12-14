import { describe, expect, it } from "vite-plus/test";
import { ENCODE_TIME_LIMIT_MS } from "../server/services/plan/limits.ts";
import {
  MS_PER_MEGAPIXEL,
  checkCost,
  costGroup,
  estimateEncodeMs,
} from "../server/services/plan/cost.ts";
import { FORMATS } from "../server/services/plan/formats.ts";

describe("costGroup", () => {
  it("puts every format in a group", () => {
    for (const format of FORMATS) {
      expect(() => costGroup({ tool: format.tool, format: format.id })).not.toThrow();
    }
  });

  it("groups formats by encoder", () => {
    expect(costGroup({ tool: "ctt", format: "bc1" })).toBe("ctt_bc_simple");
    expect(costGroup({ tool: "ctt", format: "bc5s" })).toBe("ctt_bc_simple");
    expect(costGroup({ tool: "ctt", format: "bc7" })).toBe("ctt_bc7");
    expect(costGroup({ tool: "ctt", format: "bc6hsf" })).toBe("ctt_bc6h");
    expect(costGroup({ tool: "ctt", format: "eac_rg" })).toBe("ctt_etc");
    expect(costGroup({ tool: "ctt", format: "astc_12x12" })).toBe("ctt_astc");
    expect(costGroup({ tool: "ctt", format: "rgba16float" })).toBe("ctt_uncompressed");
    expect(costGroup({ tool: "basisu", format: "uastc_hdr_6x6" })).toBe("basisu_uastc_hdr_6x6");
  });
});

describe("estimateEncodeMs", () => {
  it("scales with pixels and layers", () => {
    const output = { tool: "ctt" as const, format: "bc7", quality: "normal" as const };
    const one = estimateEncodeMs(output, { width: 1000, height: 1000, layers: 1 });
    expect(one).toBe(MS_PER_MEGAPIXEL.ctt_bc7.normal);
    expect(estimateEncodeMs(output, { width: 1000, height: 1000, layers: 6 })).toBe(6 * one);
  });
});

describe("checkCost", () => {
  const hdr4x4 = { tool: "basisu" as const, format: "astc_hdr_4x4" };

  it("accepts a job inside the limit", () => {
    const result = checkCost({ ...hdr4x4, quality: "fast" }, { width: 64, height: 64, layers: 1 });
    expect(result.ok).toBe(true);
  });

  it("rejects a job over the limit and says which quality would fit", () => {
    // Pick a size where "high" is over the limit and "fast" is under it.
    const high = MS_PER_MEGAPIXEL.basisu_astc_hdr_4x4.high;
    const fast = MS_PER_MEGAPIXEL.basisu_astc_hdr_4x4.fast;
    const megapixels = (ENCODE_TIME_LIMIT_MS / high) * 1.5;
    expect(megapixels * fast).toBeLessThan(ENCODE_TIME_LIMIT_MS);
    const side = Math.ceil(Math.sqrt(megapixels * 1_000_000));

    const result = checkCost(
      { ...hdr4x4, quality: "high" },
      { width: side, height: side, layers: 1 },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain(`${side}x${side}`);
    expect(result.message).toContain('quality "fast"');
    expect(result.message).not.toContain('"high" would fit');
  });

  it("suggests a smaller image when no quality fits", () => {
    const side = 1_000_000;
    const result = checkCost(
      { ...hdr4x4, quality: "fast" },
      { width: side, height: side, layers: 1 },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("smaller image");
  });
});
