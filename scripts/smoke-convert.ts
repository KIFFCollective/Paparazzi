// Sends every smoke case (scripts/cases.ts) through the real HTTP API: create an upload,
// PUT its parts, complete it, submit a job, poll until it finishes, download the result
// (once in full, once as a range). Prints one line per case. Manual script, never in CI.
//
// Local (mints a 10-minute token from JWT_SECRET in .env; nothing is printed):
//   node --env-file=.env scripts/smoke-convert.ts http://localhost:5173 [case-name...]
// Deployed (PAPARAZZI_TOKEN in .env, or a token from scripts/mint-token.ts):
//   node --env-file=.env scripts/smoke-convert.ts https://<worker> [case-name...]

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type JobView, apiToken, createClient } from "./api-client.ts";
import { CASES } from "./cases.ts";

const baseUrl = process.argv[2] ?? "http://localhost:5173";
const only = new Set(process.argv.slice(3));
const { authorization, api, upload, waitForJob } = createClient(
  baseUrl,
  await apiToken("smoke-convert"),
);

/** Downloads the result in full and as a 100-byte range; checks sizes and headers. */
async function checkDownload(job: JobView): Promise<string> {
  const url = `${baseUrl}${job.resultUrl}`;
  const full = await fetch(url, { headers: { authorization } });
  const bytes = (await full.arrayBuffer()).byteLength;
  const problems: string[] = [];
  if (full.status !== 200 || bytes !== job.outputBytes)
    problems.push(`full ${full.status}/${bytes}`);
  if (full.headers.get("x-content-type-options") !== "nosniff") problems.push("no nosniff");
  if (!full.headers.get("content-disposition")?.startsWith("attachment"))
    problems.push("not attachment");

  const ranged = await fetch(url, { headers: { authorization, range: "bytes=0-99" } });
  const rangedBytes = (await ranged.arrayBuffer()).byteLength;
  if (ranged.status !== 206 || rangedBytes !== 100)
    problems.push(`range ${ranged.status}/${rangedBytes}`);
  return problems.length === 0 ? "download ok" : `DOWNLOAD ${problems.join(", ")}`;
}

for (const smoke of CASES) {
  if (only.size > 0 && !only.has(smoke.name)) continue;
  const started = Date.now();
  try {
    const bytes = readFileSync(resolve("test/fixtures", smoke.fixture));
    const source = await upload(smoke.fixture, bytes);
    const submitted = await api<JobView>("POST", "/api/jobs", {
      inputs: [source.id],
      outputs: [smoke.output],
    });
    const job = await waitForJob(submitted.id);
    const tools = (job.steps ?? []).map((step) => `${step.tool}:${step.ms}`).join(" ");
    const wall = `${Date.now() - started} ms`;
    if (job.status !== "succeeded") {
      console.log(`${smoke.name} | ${source.kind} | FAILED ${job.error} | ${tools} | ${wall}`);
      continue;
    }
    const kib = Math.round((job.outputBytes ?? 0) / 1024);
    const download = await checkDownload(job);
    console.log(
      `${smoke.name} | ${source.kind} | ok ${kib} KiB | ${download} | ${tools} | ${wall}`,
    );
  } catch (error) {
    console.log(`${smoke.name} | ERROR ${error instanceof Error ? error.message : String(error)}`);
  }
}
