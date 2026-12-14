// Types that several parts of the plan share. They live in their own file so that no two
// of those parts have to import each other.

export const USAGES = ["color", "normal", "mask", "hdr"] as const;
export type Usage = (typeof USAGES)[number];

export type StepTool =
  | "ctt"
  | "basisu"
  | "vips"
  | "vipsheader"
  | "djxl"
  | "jxlinfo"
  | "node"
  | "xz"
  | "rm";

/** One command to run inside the sandbox. */
export type Step = { tool: StepTool; args: string[] };
