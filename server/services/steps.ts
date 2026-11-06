// Turns a conversion preset into the list of commands to run inside the sandbox.
// Plain functions with no I/O, so they are unit tested directly (test/steps.test.ts).
//
// M0 only knows a fixed set of presets that exercise every tool chain from the routing
// table in docs/SPEC.md section 3.3. M1 replaces presets with validated job options.

export type Tool = "ctt" | "basisu" | "vips" | "vipsheader" | "djxl" | "node";

/** Our cubemap splitter, copied into the image from container/tools/. */
export const SPLIT_CUBEMAP_SCRIPT = "/opt/paparazzi/tools/split-cubemap-dds.ts";

/** One command. Always an argument array: never a shell string, never `sh -c`. */
export type Step = { tool: Tool; args: string[] };

export type Quality = "fast" | "normal" | "high";

export const PRESETS = [
  "png-bc7-dds",
  "png-astc6x6-ktx2",
  "normal-bc5-dds",
  "exr-bc6h-dds",
  "exr-astchdr4x4-ktx2",
  "exr-astchdr6x6-ktx2",
  "equirect-bc6h-cubemap-dds",
  "equirect-astchdr6x6-cubemap-ktx2",
  "webp-anim-bc7-array-dds",
  "jxl-bc7-dds",
] as const;

export type Preset = (typeof PRESETS)[number];

export function isPreset(value: string): value is Preset {
  return (PRESETS as readonly string[]).includes(value);
}

/** What the preset expects as input, which decides the file name inside the sandbox. */
const INPUT_EXTENSION: Record<Preset, string> = {
  "png-bc7-dds": "png",
  "png-astc6x6-ktx2": "png",
  "normal-bc5-dds": "png",
  "exr-bc6h-dds": "exr",
  "exr-astchdr4x4-ktx2": "exr",
  "exr-astchdr6x6-ktx2": "exr",
  "equirect-bc6h-cubemap-dds": "exr",
  "equirect-astchdr6x6-cubemap-ktx2": "exr",
  "webp-anim-bc7-array-dds": "webp",
  "jxl-bc7-dds": "jxl",
};

export function inputFileName(preset: Preset): string {
  // basisu picks its HDR mode from the extension, so the name must keep it.
  return `in.${INPUT_EXTENSION[preset]}`;
}

export function outputFileName(preset: Preset): string {
  return preset.endsWith("-ktx2") ? "out.ktx2" : "out.dds";
}

/** Presets whose steps depend on the input, so a probe command runs first. */
export function probeStep(preset: Preset): Step | undefined {
  if (preset === "webp-anim-bc7-array-dds") {
    return { tool: "vipsheader", args: ["-f", "n-pages", inputFileName(preset)] };
  }
  return undefined;
}

/** Parses `vipsheader -f n-pages` output. Rejects anything that is not a sane count. */
export function parseFrameCount(stdout: string, maxFrames: number): number {
  const count = Number.parseInt(stdout.trim(), 10);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Could not read the frame count from "${stdout.trim()}".`);
  }
  if (count > maxFrames) {
    throw new Error(`Animation has ${count} frames; the limit is ${maxFrames}.`);
  }
  return count;
}

// Quality mapping from docs/SPEC.md 3.4. A proposal until M0 timings confirm it.
const CTT_QUALITY: Record<Quality, string> = { fast: "fast", normal: "basic", high: "slow" };
const BASISU_HDR6X6_LEVEL: Record<Quality, string> = { fast: "0", normal: "2", high: "5" };
const BASISU_UASTC_LEVEL: Record<Quality, string> = { fast: "0", normal: "1", high: "3" };

function ctt(
  inputs: string[],
  output: string,
  format: string,
  quality: Quality,
  extra: string[] = [],
): Step {
  return {
    tool: "ctt",
    args: [...inputs, "-o", output, "-f", format, "--quality", CTT_QUALITY[quality], ...extra],
  };
}

export type PlanInfo = { frameCount?: number };

/** The full command list for a preset. `info` carries probe results where needed. */
export function planSteps(preset: Preset, quality: Quality, info: PlanInfo = {}): Step[] {
  const input = inputFileName(preset);
  const output = outputFileName(preset);

  switch (preset) {
    case "png-bc7-dds":
      return [ctt([input], output, "bc7", quality, ["--mipmap"])];

    case "png-astc6x6-ktx2":
      return [ctt([input], output, "astc_6x6", quality, ["--mipmap"])];

    case "normal-bc5-dds":
      // Normal maps hold vectors, not colors, so they must not be treated as sRGB.
      return [ctt([input], output, "bc5", quality, ["--mipmap", "--input-color-space", "linear"])];

    case "exr-bc6h-dds":
      return [ctt([input], output, "bc6h", quality, ["--mipmap"])];

    case "exr-astchdr4x4-ktx2":
      return [
        {
          tool: "basisu",
          args: [
            "-hdr",
            "-uastc_level",
            BASISU_UASTC_LEVEL[quality],
            "-mipmap",
            input,
            "-output_file",
            output,
          ],
        },
      ];

    case "exr-astchdr6x6-ktx2":
      return [
        {
          tool: "basisu",
          args: [
            "-hdr_6x6",
            "-hdr_6x6_level",
            BASISU_HDR6X6_LEVEL[quality],
            "-mipmap",
            input,
            "-output_file",
            output,
          ],
        },
      ];

    case "equirect-bc6h-cubemap-dds":
      return [
        ctt([input], output, "bc6h", quality, [
          "--mipmap",
          "--cubemap",
          "--cubemap-layout",
          "equirectangular",
        ]),
      ];

    case "equirect-astchdr6x6-cubemap-ktx2": {
      // Only ctt understands panorama, cross and strip layouts, and basisu only takes
      // six separate 2D faces (it rejects a cubemap DDS). So: ctt projects the panorama
      // into an uncompressed half-float cubemap, our splitter cuts it into six 2D DDS
      // files, and basisu encodes those as one cubemap (docs/SPEC.md 3.3).
      const faces = Array.from({ length: 6 }, (_, i) => `face_${i}.dds`);
      return [
        {
          tool: "ctt",
          args: [
            input,
            "-o",
            "cube.dds",
            "-f",
            "rgba16float",
            "--cubemap",
            "--cubemap-layout",
            "equirectangular",
          ],
        },
        { tool: "node", args: [SPLIT_CUBEMAP_SCRIPT, "cube.dds", "face"] },
        {
          tool: "basisu",
          args: [
            "-hdr_6x6",
            "-hdr_6x6_level",
            BASISU_HDR6X6_LEVEL[quality],
            "-cubemap",
            "-mipmap",
            ...faces,
            "-output_file",
            output,
          ],
        },
      ];
    }

    case "webp-anim-bc7-array-dds": {
      const frameCount = info.frameCount;
      if (frameCount === undefined) {
        throw new Error("webp-anim-bc7-array-dds needs the frame count from the probe step.");
      }
      const frames = Array.from({ length: frameCount }, (_, i) => `frame_${i}.png`);
      const extract: Step[] = frames.map((frame, i) => ({
        tool: "vips",
        args: ["copy", `${input}[page=${i}]`, frame],
      }));
      // Several inputs without --cubemap make a 2D texture array, one layer per frame.
      return [...extract, ctt(frames, output, "bc7", quality, ["--mipmap"])];
    }

    case "jxl-bc7-dds":
      return [
        { tool: "djxl", args: [input, "decoded.png"] },
        ctt(["decoded.png"], output, "bc7", quality, ["--mipmap"]),
      ];
  }
}
