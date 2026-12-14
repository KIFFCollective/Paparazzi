import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { resolveOutputs } from "../server/services/options.ts";
import { previewKey } from "../server/services/retention.ts";

// The preview step of a conversion (docs/SPEC.md 7.3), with a stand-in sandbox: it is
// stored with what it shows, falls back to the source, and never fails the job.

const state = vi.hoisted(() => ({
  commands: [] as string[][],
  fails: (_command: string[]): boolean => false,
}));

vi.mock("void/limits", () => ({ UsageLimit: class extends Error {} }));
vi.mock("void/sandbox", () => ({
  getSandbox: async () => ({
    run: async (command: string[]) => {
      state.commands.push(command);
      // Every command answers with a size, except the transparency scan (alpha.ts).
      const scanning = command[1]?.endsWith("scan-alpha.ts");
      const stdout = new TextEncoder().encode(
        scanning ? "zero=0 nonopaque=0 premultiplied=0" : "64x64 uchar",
      );
      const exitCode = state.fails(command) ? 1 : 0;
      return { exitCode, stdout, stderr: new Uint8Array() };
    },
    files: {
      writeFile: async () => {},
      stat: async () => ({ size: 4 }),
      readFile: async () => ({ body: new Response("data").body }),
    },
    destroy: async () => {},
  }),
}));

// Workers' stream that fixes the length; a plain pass-through is enough here.
vi.stubGlobal(
  "FixedLengthStream",
  class extends TransformStream {
    // The real one takes the byte count, which TransformStream would read as a transformer.
    constructor() {
      super();
    }
  },
);

import { convert } from "../server/services/convert.ts";

const stored = new Map<string, unknown>();

beforeEach(() => {
  state.commands = [];
  state.fails = () => false;
  stored.clear();
});

async function run() {
  const source = { kind: "png", dynamicRange: "sdr", mayBeAnimated: false } as const;
  const { outputs } = resolveOutputs([{ format: "bc7" }], source);
  const { result } = await convert({
    jobId: "job",
    plan: { source, outputs },
    inputKey: "in",
    uploads: { get: async () => ({ body: null }) } as never,
    outputs: {
      put: async (key: string, _body: unknown, options: unknown) => stored.set(key, options),
    } as never,
    signal: new AbortController().signal,
  });
  return result;
}

const unpacked = (command: string[]) => command[0] === "basisu";

describe("the preview of a job", () => {
  it("is stored with what it shows, and stays out of the job's steps", async () => {
    const result = await run();
    expect(result.ok).toBe(true);
    expect(stored.get(previewKey("job"))).toMatchObject({ customMetadata: { of: "texture" } });
    expect(result.steps.map((step) => step.tool)).not.toContain("basisu");
  });

  it("shows the source when the texture cannot be decoded", async () => {
    state.fails = unpacked;
    expect((await run()).ok).toBe(true);
    expect(stored.get(previewKey("job"))).toMatchObject({ customMetadata: { of: "source" } });
  });

  it("is left out, not an error, when nothing works", async () => {
    state.fails = (command) => command[1] === "thumbnail";
    expect((await run()).ok).toBe(true);
    expect(stored.has(previewKey("job"))).toBe(false);
  });
});
