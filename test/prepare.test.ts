import { describe, expect, it } from "vite-plus/test";
import { ENCODE_TIME_LIMIT_MS } from "../server/services/plan/limits.ts";
import { checkCost, estimateEncodeMs } from "../server/services/plan/cost.ts";
import {
  type PrepareOptions,
  preparedSize,
  prepareFileSteps,
  roundToPowerOfTwo,
  sourceSizeProblem,
  targetSizeProblem,
} from "../server/services/plan/prepare.ts";
import { MAX_TARGET_DIMENSION, MAX_TARGET_PIXELS } from "../server/services/plan/limits.ts";

describe("roundToPowerOfTwo", () => {
  it.each([
    [1000, "up", 1024],
    [1000, "down", 512],
    [1000, "nearest", 1024],
    [700, "nearest", 512], // 700 is closer to 512 (188) than to 1024 (324)
    [768, "nearest", 1024], // a tie goes up
    [768, "down", 512],
    [512, "up", 512],
    [512, "down", 512],
    [1, "up", 1],
    [3, "down", 2],
    [3, "up", 4],
  ] as const)("%i %s gives %i", (side, mode, expected) => {
    expect(roundToPowerOfTwo(side, mode)).toBe(expected);
  });
});

describe("zero sizes", () => {
  it("refuses to round a side under 1", () => {
    expect(() => roundToPowerOfTwo(0, "down")).toThrow(/cannot be rounded/);
    expect(() => roundToPowerOfTwo(0, "nearest")).toThrow(/cannot be rounded/);
  });

  it("refuses an input with a zero side, with a clear message", () => {
    expect(() => preparedSize({ width: 0, height: 10 }, { powerOfTwo: "down" })).toThrow(
      /at least 1/,
    );
  });
});

describe("preparedSize", () => {
  const input = { width: 2000, height: 1000 };
  const size = (options: PrepareOptions) => preparedSize(input, options);

  it("leaves the size alone when nothing is asked", () => {
    expect(size({})).toEqual(input);
  });

  it("maxSize shrinks the longest side and keeps the shape", () => {
    expect(size({ maxSize: 512 })).toEqual({ width: 512, height: 256 });
    expect(preparedSize({ width: 1000, height: 2000 }, { maxSize: 512 })).toEqual({
      width: 256,
      height: 512,
    });
  });

  it("maxSize never enlarges", () => {
    expect(size({ maxSize: 4096 })).toEqual(input);
  });

  it("never makes a side smaller than one pixel", () => {
    expect(preparedSize({ width: 10000, height: 3 }, { maxSize: 100 })).toEqual({
      width: 100,
      height: 1,
    });
  });

  it("contain fits the image inside the box and keeps its shape", () => {
    expect(size({ width: 500, height: 500, fit: "contain" })).toEqual({ width: 500, height: 250 });
  });

  it("contain may enlarge", () => {
    expect(size({ width: 4000, height: 4000, fit: "contain" })).toEqual({
      width: 4000,
      height: 2000,
    });
  });

  it("cover and fill make exactly the box", () => {
    expect(size({ width: 500, height: 500, fit: "cover" })).toEqual({ width: 500, height: 500 });
    expect(size({ width: 300, height: 700, fit: "fill" })).toEqual({ width: 300, height: 700 });
  });

  it("rounds to a power of two after the resize", () => {
    expect(size({ maxSize: 600, powerOfTwo: "up" })).toEqual({ width: 1024, height: 512 });
    expect(size({ powerOfTwo: "down" })).toEqual({ width: 1024, height: 512 });
    expect(size({ powerOfTwo: "nearest" })).toEqual({ width: 2048, height: 1024 });
  });
});

describe("targetSizeProblem", () => {
  it("accepts the limits themselves", () => {
    expect(targetSizeProblem({ width: 8192, height: 8192 })).toBeUndefined();
    expect(targetSizeProblem({ width: MAX_TARGET_DIMENSION, height: 4096 })).toBeUndefined();
  });

  it("refuses a side over the limit", () => {
    expect(targetSizeProblem({ width: MAX_TARGET_DIMENSION + 1, height: 1 })).toContain(
      "longest side",
    );
  });

  it("refuses too many pixels with both sides inside the limit", () => {
    const problem = targetSizeProblem({
      width: MAX_TARGET_DIMENSION,
      height: MAX_TARGET_DIMENSION,
    });
    expect(problem).toContain(`${MAX_TARGET_PIXELS} pixels`);
  });
});

describe("the cost check sees the prepared size, not the input size", () => {
  const bc7 = { tool: "ctt" as const, format: "bc7", quality: "high" as const };

  it("refuses a huge source even when it is shrunk first", () => {
    // A solid 60000 x 60000 PNG is a few megabytes but decodes to 3.6 billion pixels.
    const input = { width: 60000, height: 60000 };
    expect(sourceSizeProblem(input, 1)).toContain("over the limit");
    // The shrunk size alone would pass; only the source rule stops it.
    const shrunk = preparedSize(input, { maxSize: 4096 });
    expect(targetSizeProblem(shrunk)).toBeUndefined();
    expect(checkCost(bc7, { ...shrunk, layers: 1 }).ok).toBe(true);
  });

  it("accepts a large source inside the limit, and counts animation frames", () => {
    expect(sourceSizeProblem({ width: 16384, height: 16384 }, 1)).toBeUndefined();
    expect(sourceSizeProblem({ width: 8192, height: 8192 }, 4)).toBeUndefined();
    expect(sourceSizeProblem({ width: 8192, height: 8192 }, 5)).toContain("5 frames");
  });

  it("adds decode and resize time for the source to the estimate", () => {
    const decoded = { width: 16384, height: 16384, layers: 1 };
    const decodeMs = estimateEncodeMs(bc7, { width: 1, height: 1, layers: 1 }, decoded);
    expect(decodeMs).toBeGreaterThan(10_000);

    // A job whose encoding alone fits, but fits no more once the source is decoded.
    const perLayerMs = estimateEncodeMs(bc7, { width: 1000, height: 1000, layers: 1 });
    const layers = Math.floor((ENCODE_TIME_LIMIT_MS - 1000) / perLayerMs);
    const shrunk = { width: 1000, height: 1000, layers };
    expect(checkCost(bc7, shrunk).ok).toBe(true);
    const result = checkCost(bc7, shrunk, decoded);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("16384x16384 source");
  });

  it("refuses a tiny input that is enlarged into too much work", () => {
    // 8192 x 8192 passes the pixel cap, but 64 layers of it would not finish in time.
    const enlarged = preparedSize(
      { width: 1, height: 1 },
      { width: 8192, height: 8192, fit: "fill" },
    );
    expect(targetSizeProblem(enlarged)).toBeUndefined();
    expect(checkCost(bc7, { ...enlarged, layers: 64 }).ok).toBe(false);
  });
});

describe("prepareFileSteps", () => {
  const input = { width: 2000, height: 1000 };
  const plan = (options: PrepareOptions, linearLight = true) =>
    prepareFileSteps("in.png", 0, input, options, linearLight);

  it("makes no steps when nothing changes", () => {
    expect(plan({})).toEqual({ steps: [], file: "in.png" });
    expect(plan({ maxSize: 4096 })).toEqual({ steps: [], file: "in.png" });
    const alreadyPowers = { width: 2048, height: 1024 };
    expect(
      prepareFileSteps(
        "in.png",
        0,
        alreadyPowers,
        { powerOfTwo: "up", powerOfTwoMethod: "pad" },
        true,
      ).steps,
    ).toEqual([]);
  });

  it("maxSize: one thumbnail to the exact size, in linear light", () => {
    expect(plan({ maxSize: 512 })).toEqual({
      steps: [
        {
          tool: "vips",
          args: [
            "thumbnail",
            "in.png",
            "resized_0.png",
            "512",
            "--height",
            "256",
            "--size",
            "force",
            "--no-rotate",
            "--linear",
          ],
        },
      ],
      file: "resized_0.png",
    });
  });

  it("leaves out --linear for data textures", () => {
    expect(plan({ maxSize: 512 }, false).steps[0].args).not.toContain("--linear");
  });

  it("contain and fill force the computed size", () => {
    expect(plan({ width: 500, height: 500, fit: "contain" }).steps[0].args.slice(3, 8)).toEqual([
      "500",
      "--height",
      "250",
      "--size",
      "force",
    ]);
    expect(plan({ width: 500, height: 500, fit: "fill" }).steps[0].args.slice(3, 8)).toEqual([
      "500",
      "--height",
      "500",
      "--size",
      "force",
    ]);
  });

  it("cover fills the box and crops the centre", () => {
    expect(plan({ width: 500, height: 500, fit: "cover" }).steps[0].args).toEqual([
      "thumbnail",
      "in.png",
      "resized_0.png",
      "500",
      "--height",
      "500",
      "--size",
      "both",
      "--crop",
      "centre",
      "--no-rotate",
      "--linear",
    ]);
  });

  it("powerOfTwo stretch: one thumbnail to the rounded size", () => {
    const result = plan({ powerOfTwo: "up", powerOfTwoMethod: "stretch" });
    expect(result.file).toBe("stretched_0.png");
    expect(result.steps.map((step) => step.args.slice(3, 6))).toEqual([
      ["2048", "--height", "1024"],
    ]);
  });

  it("powerOfTwo pad up: centres the image on a larger canvas without scaling it", () => {
    const result = prepareFileSteps(
      "in.png",
      0,
      { width: 1000, height: 600 },
      { powerOfTwo: "up", powerOfTwoMethod: "pad" },
      true,
    );
    expect(result).toEqual({
      steps: [
        {
          tool: "vips",
          args: [
            "embed",
            "in.png",
            "padded_0.png",
            "12",
            "212",
            "1024",
            "1024",
            "--extend",
            "black",
          ],
        },
      ],
      file: "padded_0.png",
    });
  });

  it("powerOfTwo pad down: shrinks the image to fit, then pads", () => {
    const result = prepareFileSteps(
      "in.png",
      0,
      { width: 1000, height: 600 },
      { powerOfTwo: "down", powerOfTwoMethod: "pad" },
      true,
    );
    expect(result.steps.map((step) => step.args[0])).toEqual(["thumbnail", "embed"]);
    expect(result.steps[0].args.slice(3, 6)).toEqual(["512", "--height", "307"]);
    expect(result.steps[1].args.slice(3)).toEqual(
      ["0", "102", "512", "512", "--extend", "black"].slice(0, 6),
    );
  });

  it("resize and power of two chain through the files", () => {
    const result = plan({ maxSize: 600, powerOfTwo: "up", powerOfTwoMethod: "stretch" });
    expect(result.steps.map((step) => [step.args[1], step.args[2]])).toEqual([
      ["in.png", "resized_0.png"],
      ["resized_0.png", "stretched_0.png"],
    ]);
  });
});
