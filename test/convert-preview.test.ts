import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { type OutputSpec } from "../server/services/plan/schema.ts";
import { resolveOutputs } from "../server/services/plan/resolve.ts";
import { previewKey } from "../server/services/results/retention.ts";

// The preview step of a conversion (docs/SPEC.md 7.3), with a stand-in sandbox: it is
// stored with what it shows, falls back to the source, and never fails the job.

const state = vi.hoisted(() => ({
  commands: [] as string[][],
  fails: (_command: string[]): boolean => false,
  size: "64x64 uchar",
  onRun: (_command: string[]): void => {},
}));

vi.mock("void/limits", () => ({ UsageLimit: class extends Error {} }));
vi.mock("void/sandbox", () => ({
  getSandbox: async () => ({
    run: async (command: string[]) => {
      state.commands.push(command);
      state.onRun(command);
      // Every command answers with a size, except the transparency scan (alpha.ts).
      const scanning = command[1]?.endsWith("scan-alpha.ts");
      const stdout = new TextEncoder().encode(
        scanning ? "zero=0 nonopaque=0 premultiplied=0" : state.size,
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

import { convert } from "../server/services/jobs/sandbox.ts";

const stored = new Map<string, unknown>();

beforeEach(() => {
  state.commands = [];
  state.fails = () => false;
  state.size = "64x64 uchar";
  state.onRun = () => {};
  stored.clear();
});

async function run(specs: OutputSpec[] = [{ format: "bc7" }], signal?: AbortSignal) {
  const source = { kind: "png", dynamicRange: "sdr", mayBeAnimated: false } as const;
  const { outputs } = resolveOutputs(specs, source);
  const { result } = await convert({
    jobId: "job",
    plan: { source, outputs },
    inputKey: "in",
    uploads: { get: async () => ({ body: null }) } as never,
    outputs: {
      put: async (key: string, _body: unknown, options: unknown) => stored.set(key, options),
    } as never,
    signal: signal ?? new AbortController().signal,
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

  it("is left out, not an error, when nothing works, and says so", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.fails = (command) => command[1] === "thumbnail";
    const result = await run();
    expect(result).toMatchObject({
      ok: true,
      warnings: [expect.stringMatching(/^Warning: no preview.*failed/)],
    });
    expect(stored.has(previewKey("job"))).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Preview of job job"));
    log.mockRestore();
  });

  it("is made after every output, so it takes no time from one", async () => {
    const result = await run([{ format: "bc7" }, { format: "bc1" }]);
    expect(result.ok && result.results.map((file) => file.key)).toEqual([
      "jobs/job/out.dds",
      "jobs/job/1/out.dds",
    ]);
    const tools = state.commands.map((command) => command.join(" "));
    const lastEncode = tools.reduce(
      (found, command, i) => (/^ctt .*-f bc/.test(command) ? i : found),
      -1,
    );
    expect(tools[lastEncode]).toContain("-f bc7");
    expect(tools.findIndex((command) => command.startsWith("basisu"))).toBeGreaterThan(lastEncode);
  });

  it("is skipped, with a warning, when the job has already run too long", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // A slow encode: nearly all of the ten minutes are gone when it ends.
    state.onRun = (command) => {
      if (command[0] === "ctt") vi.setSystemTime(Date.now() + 9.9 * 60 * 1000);
    };
    const result = await run();
    vi.useRealTimers();
    expect(result).toMatchObject({
      ok: true,
      warnings: [expect.stringMatching(/^Warning: no preview.*time/)],
    });
    expect(state.commands.map((command) => command[1])).not.toContain("thumbnail");
    expect(stored.has(previewKey("job"))).toBe(false);
  });

  it("does not fail a job that runs out of time while making it", async () => {
    const deadline = new AbortController();
    state.onRun = (command) => {
      if (command[0] !== "basisu") return;
      deadline.abort();
      throw new Error("aborted");
    };
    state.fails = (command) => command[1] === "thumbnail";
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await run([{ format: "bc7" }, { format: "bc1" }], deadline.signal);
    log.mockRestore();
    expect(result.ok && result.results).toHaveLength(2);
  });
});
