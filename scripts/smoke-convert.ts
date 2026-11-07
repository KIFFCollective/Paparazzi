// Sends every smoke case (scripts/cases.ts) through the real HTTP API: create an upload,
// PUT its parts, complete it, submit a job, poll until it finishes, download the result
// (once in full, once as a range). Prints one line per case. Manual script, never in CI.
//
// Local (mints a 10-minute token from JWT_SECRET in .env; nothing is printed):
//   node --env-file=.env scripts/smoke-convert.ts http://localhost:5173 [case-name...]
// Deployed (token from scripts/mint-token.ts, passed through the environment):
//   PAPARAZZI_TOKEN=... node scripts/smoke-convert.ts https://<worker> [case-name...]

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sign } from "hono/jwt";
import { CASES } from "./cases.ts";

const baseUrl = process.argv[2] ?? "http://localhost:5173";
const only = new Set(process.argv.slice(3));
const POLL_MS = 1000;
const JOB_TIMEOUT_MS = 14 * 60 * 1000;

async function token(): Promise<string> {
  if (process.env.PAPARAZZI_TOKEN) return process.env.PAPARAZZI_TOKEN;
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("Set PAPARAZZI_TOKEN, or JWT_SECRET (with --env-file=.env).");
  const now = Math.floor(Date.now() / 1000);
  return sign({ sub: "smoke-convert", iat: now, exp: now + 600 }, secret, "HS256");
}

const authorization = `Bearer ${await token()}`;

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json()) as T & { error?: { message: string } };
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${json.error?.message}`);
  return json;
}

type UploadView = { id: string; partSize: number; partCount: number; kind?: string };
type JobView = {
  id: string;
  status: string;
  resultUrl?: string;
  outputBytes?: number;
  error?: string;
  notes: string[];
  steps?: Array<{ tool: string; ms: number }>;
};

async function upload(fileName: string, bytes: Buffer): Promise<UploadView> {
  const created = await api<UploadView>("POST", "/api/uploads", { fileName, size: bytes.length });
  for (let n = 1; n <= created.partCount; n++) {
    const part = bytes.subarray((n - 1) * created.partSize, n * created.partSize);
    const response = await fetch(`${baseUrl}/api/uploads/${created.id}/parts/${n}`, {
      method: "PUT",
      headers: { authorization, "content-length": String(part.length) },
      body: new Uint8Array(part),
    });
    if (!response.ok) throw new Error(`part ${n}: ${response.status} ${await response.text()}`);
  }
  return api<UploadView>("POST", `/api/uploads/${created.id}/complete`);
}

async function waitForJob(id: string): Promise<JobView> {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const job = await api<JobView>("GET", `/api/jobs/${id}`);
    if (job.status === "succeeded" || job.status === "failed") return job;
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
  throw new Error(`job ${id} did not finish in time`);
}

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
