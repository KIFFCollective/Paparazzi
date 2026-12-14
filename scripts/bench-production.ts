// Times conversions on a deployed Worker, for the cost table in server/services/plan/cost.ts
// (SPEC 3.4, 8). Uploads one fixture once, then runs every format x quality pair on it,
// a few jobs at a time, and prints the encoder time per megapixel. Manual script.
//
//   node --env-file=.env scripts/bench-production.ts <base-url> <fixture> <format,...> \
//     [quality,...] [--jobs=3] [--out=results.jsonl]
//
// Example:
//   node --env-file=.env scripts/bench-production.ts https://<worker> sky_4k.exr \
//     astc_hdr_4x4,bc6h fast,normal,high --out=bench.jsonl

import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { apiCredential, createClient } from "./api-client.ts";

/** Pixel counts of the fixtures we time (scripts/fetch-fixtures.ts and Poly Haven). */
const FIXTURE_PIXELS: Record<string, number> = {
  "sky_2k.exr": 2048 * 1024,
  "sky_4k.exr": 4096 * 2048,
  "sky_8k.exr": 8192 * 4096,
  "brick_2k.png": 2048 * 2048,
  "brick_4k.png": 4096 * 4096,
  "brick_8k.png": 8192 * 8192,
};

const ENCODERS = new Set(["ctt", "basisu"]);

const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const flags = new Map(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith("--"))
    .map((arg) => arg.slice(2).split("=") as [string, string]),
);
const [baseUrl, fixture, formatList, qualityList = "fast,normal,high"] = positional;
if (!baseUrl || !fixture || !formatList) {
  console.error("usage: bench-production.ts <base-url> <fixture> <format,...> [quality,...]");
  process.exit(2);
}
const pixels = FIXTURE_PIXELS[fixture];
if (!pixels) throw new Error(`Add ${fixture} to FIXTURE_PIXELS first.`);
const parallel = Number(flags.get("jobs") ?? 3);
const outFile = flags.get("out");

const client = createClient(baseUrl, await apiCredential("bench-production"));

const uploadStarted = Date.now();
const source = await client.upload(fixture, readFileSync(resolve("test/fixtures", fixture)));
console.log(`uploaded ${fixture} as ${source.kind} in ${Date.now() - uploadStarted} ms`);

type Pair = { format: string; quality: string };
const pairs: Pair[] = formatList
  .split(",")
  .flatMap((format) => qualityList.split(",").map((quality) => ({ format, quality })));

async function runPair({ format, quality }: Pair): Promise<void> {
  const started = Date.now();
  try {
    const submitted = await client.api<{ id: string }>("POST", "/api/jobs", {
      inputs: [source.id],
      outputs: [{ format, quality }],
    });
    const job = await client.waitForJob(submitted.id);
    const steps = job.steps ?? [];
    const encodeMs = steps
      .filter((step) => ENCODERS.has(step.tool))
      .reduce((sum, step) => sum + step.ms, 0);
    const megapixels = pixels / 1_000_000;
    const record = {
      fixture,
      format,
      quality,
      status: job.status,
      error: job.error,
      megapixels,
      encodeMs,
      msPerMegapixel: Math.round(encodeMs / megapixels),
      toolsMs: steps.reduce((sum, step) => sum + step.ms, 0),
      wallMs: Date.now() - started,
      outputBytes: job.outputBytes,
      steps: steps.map((step) => `${step.tool}:${step.ms}`).join(" "),
    };
    if (outFile) appendFileSync(outFile, `${JSON.stringify(record)}\n`);
    console.log(
      [
        `${format}/${quality}`,
        job.status,
        `encode ${encodeMs} ms`,
        `${record.msPerMegapixel} ms/MP`,
        `wall ${record.wallMs} ms`,
        job.error ?? "",
      ].join(" | "),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`${format}/${quality} | ERROR ${message}`);
  }
}

// A small fixed pool: each worker takes the next pair until none are left.
const queue = [...pairs];
await Promise.all(
  Array.from({ length: parallel }, async () => {
    for (let pair = queue.shift(); pair; pair = queue.shift()) await runPair(pair);
  }),
);
