// Sends every smoke case (scripts/cases.ts) through the real HTTP API: create an upload,
// PUT its parts, complete it, submit a job, poll until it finishes, download the result
// (once in full, once as a range). Prints one line per case. Manual script, never in CI.
//
// With an API key in PAPARAZZI_API_KEY (local: see scripts/local-key.ts):
//   node scripts/smoke-convert.ts http://localhost:5173 [case-name...]
// Token mode (a self-hosted server without Bouncer; JWT_SECRET in .env):
//   node --env-file=.env scripts/smoke-convert.ts <base-url> [case-name...]

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type JobView, apiCredential, createClient } from "./api-client.ts";
import { readImageSize } from "../container/tools/image-size-headers.ts";
import { CASES, type SmokeCase } from "./cases.ts";

const baseUrl = process.argv[2] ?? "http://localhost:5173";
const only = new Set(process.argv.slice(3));
const { authorization, api, upload, waitForJob } = createClient(
  baseUrl,
  await apiCredential("smoke-convert"),
);

/** Downloads the result in full and as a 100-byte range; checks sizes and headers. */
async function checkDownload(job: JobView, smoke: SmokeCase): Promise<string> {
  const lzma = smoke.output.compression === "lzma";
  // A wrapped texture's header cannot be read without decompressing it.
  const expectSize = lzma ? undefined : smoke.expectSize;
  const url = `${baseUrl}${job.resultUrl}`;
  const full = await fetch(url, { headers: { authorization } });
  const bytes = (await full.arrayBuffer()).byteLength;
  const problems: string[] = [];
  if (full.status !== 200 || bytes !== job.outputBytes)
    problems.push(`full ${full.status}/${bytes}`);
  if (full.headers.get("x-content-type-options") !== "nosniff") problems.push("no nosniff");
  if (!full.headers.get("content-disposition")?.startsWith("attachment"))
    problems.push("not attachment");
  if (lzma) {
    // The .lzma header of xz: properties 5d, an 8 MiB dictionary, size unknown.
    const head = new Uint8Array(
      await (await fetch(url, { headers: { authorization, range: "bytes=0-12" } })).arrayBuffer(),
    );
    const hex = Buffer.from(head).toString("hex");
    if (hex !== "5d00008000ffffffffffffffff") problems.push(`lzma header ${hex}`);
  }

  const ranged = await fetch(url, { headers: { authorization, range: "bytes=0-99" } });
  const rangedBytes = (await ranged.arrayBuffer()).byteLength;
  if (ranged.status !== 206 || rangedBytes !== 100)
    problems.push(`range ${ranged.status}/${rangedBytes}`);
  if (expectSize) {
    // The first bytes hold the DDS or KTX2 header, which carries the size.
    const headResponse = await fetch(url, { headers: { authorization, range: "bytes=0-255" } });
    const head = new Uint8Array(await headResponse.arrayBuffer());
    const container = new TextDecoder().decode(head.subarray(0, 4)) === "DDS " ? "dds" : "ktx2";
    const written = readImageSize(container, head);
    if (written.width !== expectSize.width || written.height !== expectSize.height) {
      problems.push(
        `size ${written.width}x${written.height}, wanted ${expectSize.width}x${expectSize.height}`,
      );
    }
  }
  return problems.length === 0 ? "download ok" : `DOWNLOAD ${problems.join(", ")}`;
}

/** Fetches the preview and says whether it shows the texture or the source. */
async function checkPreview(job: JobView): Promise<string> {
  const response = await fetch(`${baseUrl}/api/jobs/${job.id}/preview`, {
    headers: { authorization },
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  const riff = new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF";
  if (response.status !== 200 || !riff) return `PREVIEW ${response.status}`;
  return `preview ${response.headers.get("paparazzi-preview-of")}`;
}

/** Downloads every result after the first and checks its size. */
async function checkOtherResults(job: JobView): Promise<string> {
  const notes: string[] = [];
  for (const result of (job.results ?? []).slice(1)) {
    const response = await fetch(`${baseUrl}${result.resultUrl}`, { headers: { authorization } });
    const bytes = (await response.arrayBuffer()).byteLength;
    notes.push(
      response.status === 200 && bytes === result.bytes
        ? `${result.format} ${Math.round(bytes / 1024)} KiB`
        : `DOWNLOAD result ${result.index} ${response.status}/${bytes}`,
    );
  }
  return notes.length === 0 ? "" : ` + ${notes.join(" + ")}`;
}

for (const smoke of CASES) {
  if (only.size > 0 && !only.has(smoke.name)) continue;
  const started = Date.now();
  try {
    const bytes = readFileSync(resolve("test/fixtures", smoke.fixture));
    const source = await upload(smoke.fixture, bytes);
    const info = await api<{ width?: number; notes: string[] }>(
      "GET",
      `/api/uploads/${source.id}/info`,
    );
    const inspected = info.width === undefined ? "info no size" : `info ${info.width} wide`;
    const submitted = await api<JobView>("POST", "/api/jobs", {
      inputs: [source.id],
      outputs: [smoke.output, ...(smoke.moreOutputs ?? [])],
    });
    const job = await waitForJob(submitted.id);
    const tools = (job.steps ?? []).map((step) => `${step.tool}:${step.ms}`).join(" ");
    const wall = `${Date.now() - started} ms`;
    if (job.status !== "succeeded") {
      console.log(`${smoke.name} | ${source.kind} | FAILED ${job.error} | ${tools} | ${wall}`);
      continue;
    }
    const kib = Math.round((job.outputBytes ?? 0) / 1024);
    const download = await checkDownload(job, smoke);
    const others = await checkOtherResults(job);
    const preview = await checkPreview(job);
    console.log(
      `${smoke.name} | ${source.kind} | ok ${kib} KiB${others} | ${download} | ${preview} | ${inspected} | ${tools} | ${wall}`,
    );
  } catch (error) {
    console.log(`${smoke.name} | ERROR ${error instanceof Error ? error.message : String(error)}`);
  }
}
