// A small client for the HTTP API, shared by the manual scripts (smoke-convert,
// bench-production, smoke-mcp). Never used by the Worker.
//
// The token comes from PAPARAZZI_TOKEN, or is minted for 10 minutes from JWT_SECRET
// (run the script with --env-file=.env). Neither is ever printed.

import { sign } from "hono/jwt";

const POLL_MS = 1000;
const JOB_TIMEOUT_MS = 14 * 60 * 1000;

export type UploadView = {
  id: string;
  partSize: number;
  partCount: number;
  partUrlTemplate: string;
  kind?: string;
};

export type JobView = {
  id: string;
  status: string;
  resultUrl?: string;
  outputBytes?: number;
  error?: string;
  notes: string[];
  steps?: Array<{ tool: string; ms: number; exitCode: number }>;
};

/** A bearer token for the API: PAPARAZZI_TOKEN, or one minted from JWT_SECRET. */
export async function apiToken(subject: string): Promise<string> {
  if (process.env.PAPARAZZI_TOKEN) return process.env.PAPARAZZI_TOKEN;
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("Set PAPARAZZI_TOKEN, or JWT_SECRET (with --env-file=.env).");
  const now = Math.floor(Date.now() / 1000);
  return sign({ sub: subject, iat: now, exp: now + 600 }, secret, "HS256");
}

export function createClient(baseUrl: string, token: string) {
  const authorization = `Bearer ${token}`;

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { authorization, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await response.json()) as T & { error?: { message: string } };
    if (!response.ok) {
      throw new Error(`${method} ${path}: ${response.status} ${json.error?.message}`);
    }
    return json;
  }

  /** Sends every part of an upload created elsewhere (HTTP or MCP). */
  async function putParts(created: UploadView, bytes: Buffer): Promise<void> {
    for (let n = 1; n <= created.partCount; n++) {
      const part = bytes.subarray((n - 1) * created.partSize, n * created.partSize);
      const path = created.partUrlTemplate.replace("{n}", String(n));
      const response = await fetch(`${baseUrl}${path}`, {
        method: "PUT",
        headers: { authorization, "content-length": String(part.length) },
        body: new Uint8Array(part),
      });
      if (!response.ok) throw new Error(`part ${n}: ${response.status} ${await response.text()}`);
    }
  }

  async function upload(fileName: string, bytes: Buffer): Promise<UploadView> {
    const created = await api<UploadView>("POST", "/api/uploads", {
      fileName,
      size: bytes.length,
    });
    await putParts(created, bytes);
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

  return { authorization, api, putParts, upload, waitForJob };
}
