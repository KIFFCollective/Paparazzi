import { describe, expect, it } from "vite-plus/test";
import { resolveOutput } from "../server/services/plan/resolve.ts";
import { measureOutputStep } from "../server/services/plan/routing.ts";
import { WARNING_PREFIX, blockSizeWarning } from "../server/services/plan/warnings.ts";

const BC = ["bc1", "bc2", "bc3", "bc4", "bc4s", "bc5", "bc5s", "bc6h", "bc6hsf", "bc7"];

describe("the block size warning", () => {
  it.each(BC)("warns for %s when a side is not a multiple of 4", (format: string) => {
    for (const [width, height] of [
      [63, 64],
      [64, 63],
      [66, 66],
      [1, 1],
    ]) {
      const warning = blockSizeWarning(format, { width, height });
      expect(warning).toContain(WARNING_PREFIX);
      expect(warning).toContain(`${format} output is ${width}x${height}`);
      expect(warning).toContain("Direct3D 11");
    }
  });

  it.each(BC)("says nothing for %s when both sides are multiples of 4", (format: string) => {
    expect(blockSizeWarning(format, { width: 64, height: 128 })).toBeUndefined();
    expect(blockSizeWarning(format, { width: 4, height: 4 })).toBeUndefined();
  });

  it.each(["astc_6x6", "etc2_rgba", "eac_r", "rgba8unorm", "astc_hdr_4x4"])(
    "says nothing for %s, which is not a BC format",
    (format: string) => {
      expect(blockSizeWarning(format, { width: 63, height: 61 })).toBeUndefined();
    },
  );

  it("reads the size from the written file", () => {
    const source = { kind: "png" as const, dynamicRange: "sdr" as const, mayBeAnimated: false };
    const { output } = resolveOutput({ format: "bc7", cubemap: "cross" }, source, "outputs.0");
    expect(measureOutputStep(output).args.slice(1)).toEqual(["dds", "out.dds"]);
  });
});
