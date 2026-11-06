// Sends every M0 fixture through the dev conversion route and prints a timing table.
// Manual script, never run in CI. Start the app first (`npm run dev`), then:
//   node scripts/smoke-convert.ts [baseUrl] [quality...]
// Example: node scripts/smoke-convert.ts http://localhost:5173 fast normal high

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const baseUrl = process.argv[2] ?? "http://localhost:5173";
const qualities = process.argv.length > 3 ? process.argv.slice(3) : ["normal"];

const CASES: Array<{ preset: string; fixture: string }> = [
  { preset: "png-bc7-dds", fixture: "brick_2k.png" },
  { preset: "png-bc7-dds", fixture: "brick_4k.png" },
  { preset: "png-astc6x6-ktx2", fixture: "brick_2k.png" },
  { preset: "normal-bc5-dds", fixture: "brick_normal_2k.png" },
  { preset: "exr-bc6h-dds", fixture: "sky_2k.exr" },
  { preset: "exr-astchdr4x4-ktx2", fixture: "sky_2k.exr" },
  { preset: "exr-astchdr6x6-ktx2", fixture: "sky_2k.exr" },
  { preset: "equirect-bc6h-cubemap-dds", fixture: "sky_2k.exr" },
  { preset: "equirect-astchdr6x6-cubemap-ktx2", fixture: "sky_1k.exr" },
  { preset: "webp-anim-bc7-array-dds", fixture: "anim.webp" },
  { preset: "jxl-bc7-dds", fixture: "brick_2k.jxl" },
];

type Step = { tool: string; exitCode: number; ms: number; stderr: string };
type Response = {
  result: { status: string; totalMs?: number; outputBytes?: number; error?: string };
  steps: Step[];
};

const rows: string[] = [];
for (const quality of qualities) {
  for (const { preset, fixture } of CASES) {
    const body = readFileSync(resolve("test/fixtures", fixture));
    const started = Date.now();
    const response = await fetch(
      `${baseUrl}/api/dev/convert?preset=${preset}&quality=${quality}&mode=sync`,
      { method: "POST", body },
    );
    const wallMs = Date.now() - started;
    const json = (await response.json()) as Response;
    const tools = json.steps.map((s) => `${s.tool}:${s.ms}`).join(" ");
    const outcome =
      json.result.status === "succeeded"
        ? `ok ${Math.round((json.result.outputBytes ?? 0) / 1024)} KiB`
        : `FAILED ${json.result.error ?? json.result.status}`;
    rows.push([quality, preset, fixture, `${wallMs} ms`, tools, outcome].join(" | "));
    console.log(rows.at(-1));
  }
}
