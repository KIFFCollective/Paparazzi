import type { InputKind } from "../uploads/sniff.ts";
import { MAX_SOURCE_PIXELS, MAX_TARGET_DIMENSION, MAX_TARGET_PIXELS } from "./limits.ts";
import type { Step } from "./types.ts";

// The prepare step (docs/SPEC.md 3.3 and 3.4): resize, then round up or down to a power
// of two, both done by libvips before the encoder runs. Plain functions with no I/O,
// unit tested in test/prepare.test.ts.
//
// The size of the result is worked out here, from the input's size, before any step
// runs. The cost check reads it (cost.ts), so an oversized request is refused before the
// sandbox does any work on it.

/** Sources libvips reads, so they can be resized and flipped (not EXR, Radiance, BMP, DDS, KTX2). */
export const RESIZABLE_SOURCES: readonly InputKind[] = [
  "png",
  "jpeg",
  "tiff",
  "gif",
  "webp",
  "avif",
  "jxl",
];

export const FITS = ["contain", "cover", "fill"] as const;
export const POWER_OF_TWO_MODES = ["none", "up", "down", "nearest"] as const;
export const POWER_OF_TWO_METHODS = ["pad", "stretch"] as const;

export type Fit = (typeof FITS)[number];
export type PowerOfTwoMode = (typeof POWER_OF_TWO_MODES)[number];
export type PowerOfTwoMethod = (typeof POWER_OF_TWO_METHODS)[number];

/** The prepare fields of a resolved output. All absent means "leave the size alone". */
export type PrepareOptions = {
  maxSize?: number;
  width?: number;
  height?: number;
  fit?: Fit;
  powerOfTwo?: Exclude<PowerOfTwoMode, "none">;
  powerOfTwoMethod?: PowerOfTwoMethod;
};

export type Size = { width: number; height: number };

export function wantsResize(options: PrepareOptions): boolean {
  return options.maxSize !== undefined || options.width !== undefined;
}

export function wantsPrepare(options: PrepareOptions): boolean {
  return wantsResize(options) || options.powerOfTwo !== undefined;
}

// --- Sizes -------------------------------------------------------------------------

/** What the resize does: the size it makes, and whether it crops to get there. */
type ResizePlan = { size: Size; crop: boolean };

/** The resize this request asks for, or undefined when the image is already right. */
function resizePlan(input: Size, options: PrepareOptions): ResizePlan | undefined {
  if (options.maxSize !== undefined) {
    // A cap: it only ever shrinks.
    const longest = Math.max(input.width, input.height);
    if (longest <= options.maxSize) return undefined;
    return {
      size: fitInside(input, { width: options.maxSize, height: options.maxSize }),
      crop: false,
    };
  }
  if (options.width === undefined || options.height === undefined) return undefined;

  const box = { width: options.width, height: options.height };
  const fit = options.fit ?? "contain";
  const size = fit === "contain" ? fitInside(input, box) : box;
  if (size.width === input.width && size.height === input.height) return undefined;
  return { size, crop: fit === "cover" };
}

/** The largest size with the input's shape that fits the box (either side may grow). */
function fitInside(input: Size, box: Size): Size {
  // Compare the ratios by cross multiplication, so no rounding decides which side limits.
  if (box.width * input.height <= box.height * input.width) {
    return { width: box.width, height: atLeastOne((input.height * box.width) / input.width) };
  }
  return { width: atLeastOne((input.width * box.height) / input.height), height: box.height };
}

function atLeastOne(value: number): number {
  return Math.max(1, Math.round(value));
}

/** The power of two for one side. A tie between two powers goes up. */
export function roundToPowerOfTwo(side: number, mode: Exclude<PowerOfTwoMode, "none">): number {
  if (!Number.isInteger(side) || side < 1) {
    throw new Error(`A side of ${side} pixels cannot be rounded to a power of two.`);
  }
  let above = 1;
  while (above < side) above *= 2;
  if (above === side) return side;
  const below = above / 2;
  if (mode === "up") return above;
  if (mode === "down") return below;
  return side - below < above - side ? below : above;
}

/** The size of the image after the prepare step. Equals the input when nothing is asked. */
export function preparedSize(input: Size, options: PrepareOptions): Size {
  if (input.width < 1 || input.height < 1) {
    throw new Error(`The input is ${input.width}x${input.height}; both sides must be at least 1.`);
  }
  const resized = resizePlan(input, options)?.size ?? input;
  if (options.powerOfTwo === undefined) return resized;
  return {
    width: roundToPowerOfTwo(resized.width, options.powerOfTwo),
    height: roundToPowerOfTwo(resized.height, options.powerOfTwo),
  };
}

/**
 * A message when the prepared size is over a limit, or undefined. Checked before any
 * step runs, so a tiny input cannot be upscaled into a memory or time bomb.
 */
export function targetSizeProblem(size: Size): string | undefined {
  const shape = `${size.width}x${size.height}`;
  if (size.width > MAX_TARGET_DIMENSION || size.height > MAX_TARGET_DIMENSION) {
    return `The prepared texture would be ${shape}; the longest side may be ${MAX_TARGET_DIMENSION}.`;
  }
  if (size.width * size.height > MAX_TARGET_PIXELS) {
    return `The prepared texture would be ${shape}, which is over the limit of ${MAX_TARGET_PIXELS} pixels.`;
  }
  return undefined;
}

/**
 * A message when the decoded source is too large to prepare, or undefined. A small file
 * can decode to a huge image (a solid-colour PNG compresses to almost nothing), so the
 * limit is on the measured size, checked before any decoding. `layers` counts animation
 * frames, each decoded and resized on its own.
 */
export function sourceSizeProblem(size: Size, layers: number): string | undefined {
  if (size.width * size.height * layers <= MAX_SOURCE_PIXELS) return undefined;
  const frames = layers > 1 ? ` x ${layers} frames` : "";
  return (
    `The source is ${size.width}x${size.height}${frames}, over the limit of ${MAX_SOURCE_PIXELS} ` +
    "pixels for a job that resizes or projects a panorama. Shrink the source first, or leave out the resize options."
  );
}

/** Our resize that keeps the colour of fully transparent pixels (container/tools/). */
export const THUMBNAIL_SCRIPT = "/opt/paparazzi/tools/thumbnail.ts";

/**
 * Whether a resize must keep the colour under alpha 0. "opaque" and "premultiplied"
 * outputs multiply the colour by alpha, so black is what they ask for.
 */
export function keepsHiddenColor(output: { alpha?: string }): boolean {
  return output.alpha !== "opaque" && output.alpha !== "premultiplied";
}

/** Whether a resize of this source for this output has colour under alpha 0 to keep. */
export function mayHideColor(
  kind: InputKind,
  output: { alpha?: string },
  measured: { alpha?: false },
): boolean {
  return kind !== "jpeg" && measured.alpha !== false && keepsHiddenColor(output);
}

/** The size going into and coming out of each resize that prepareFileSteps plans. */
export function resizeSizes(input: Size, options: PrepareOptions): { from: Size; to: Size }[] {
  const sizes: { from: Size; to: Size }[] = [];
  let from = input;
  for (const step of prepareFileSteps("in.png", 0, input, options, false).steps) {
    const [command, , , width, , height] = step.args;
    if (command !== "thumbnail") {
      // embed: pads the canvas to args 5 and 6 without resampling.
      from = { width: Number(step.args[5]), height: Number(step.args[6]) };
      continue;
    }
    const to = { width: Number(width), height: Number(height) };
    sizes.push({ from, to });
    from = to;
  }
  return sizes;
}

// --- Steps -------------------------------------------------------------------------

/**
 * The libvips steps for one file, each reading the file the one before it wrote. Returns
 * the steps and the name of the last file. `linearLight` shrinks and grows in linear
 * light, which is right for sRGB colour and wrong for data such as normal maps.
 */
export function prepareFileSteps(
  file: string,
  index: number,
  input: Size,
  options: PrepareOptions,
  linearLight: boolean,
  keepColor = false,
): { steps: Step[]; file: string } {
  const shrink = (from: string, to: string, target: Size, crop: boolean) =>
    thumbnail(from, to, target, crop, linearLight, keepColor);
  const steps: Step[] = [];
  let current = file;
  let size = input;
  const next = (label: string) => `${label}_${index}.png`;

  const resize = resizePlan(input, options);
  if (resize) {
    const out = next("resized");
    steps.push(shrink(current, out, resize.size, resize.crop));
    current = out;
    size = resize.size;
  }

  if (options.powerOfTwo !== undefined) {
    const target = {
      width: roundToPowerOfTwo(size.width, options.powerOfTwo),
      height: roundToPowerOfTwo(size.height, options.powerOfTwo),
    };
    if (target.width !== size.width || target.height !== size.height) {
      if (options.powerOfTwoMethod === "pad") {
        // Keep the picture's shape: shrink it only if it does not fit, then centre it
        // on a transparent (or black) canvas.
        const inside = shrinkToFit(size, target);
        if (inside.width !== size.width || inside.height !== size.height) {
          const out = next("fitted");
          steps.push(shrink(current, out, inside, false));
          current = out;
        }
        const out = next("padded");
        const x = Math.floor((target.width - inside.width) / 2);
        const y = Math.floor((target.height - inside.height) / 2);
        steps.push({
          tool: "vips",
          args: [
            "embed",
            current,
            out,
            `${x}`,
            `${y}`,
            `${target.width}`,
            `${target.height}`,
            "--extend",
            "black",
          ],
        });
        current = out;
      } else {
        const out = next("stretched");
        steps.push(shrink(current, out, target, false));
        current = out;
      }
    }
  }
  return { steps, file: current };
}

/** The picture scaled down, never up, until it fits the canvas. */
function shrinkToFit(picture: Size, canvas: Size): Size {
  if (picture.width <= canvas.width && picture.height <= canvas.height) return picture;
  return fitInside(picture, canvas);
}

/**
 * One `vips thumbnail`. Given the exact size (`--size force`) it makes exactly that, and
 * it can shrink on load for large JPEGs. With `crop` it fills the size and cuts the
 * overflow from the centre. EXIF rotation is left alone, as it is without a resize.
 *
 * thumbnail multiplies the colour by alpha, which turns fully transparent pixels black.
 * With `keepColor` our script runs the same resize and then puts their colour back.
 */
function thumbnail(
  input: string,
  output: string,
  size: Size,
  crop: boolean,
  linearLight: boolean,
  keepColor: boolean,
): Step {
  const args = [input, output, `${size.width}`, "--height", `${size.height}`];
  args.push("--size", crop ? "both" : "force");
  if (crop) args.push("--crop", "centre");
  args.push("--no-rotate");
  if (linearLight) args.push("--linear");
  if (keepColor) return { tool: "node", args: [THUMBNAIL_SCRIPT, ...args] };
  return { tool: "vips", args: ["thumbnail", ...args] };
}
