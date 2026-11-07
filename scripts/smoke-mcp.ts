// Runs one conversion through the MCP endpoint, the way an agent would: list_formats,
// create_upload, PUT the parts over HTTP, complete_upload, submit_job, poll
// get_job_status, get_result, then download the file. Also checks that a bad request
// comes back as a readable tool error. Manual script, never in CI.
//
//   node --env-file=.env scripts/smoke-mcp.ts http://localhost:5173 [fixture] [format]
//
// It speaks plain JSON-RPC over fetch (the 2025 stateless form the SDK still serves),
// so it needs no MCP client package.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type JobView, type UploadView, apiToken, createClient } from "./api-client.ts";

const baseUrl = process.argv[2] ?? "http://localhost:5173";
const fixture = process.argv[3] ?? "brick_512.png";
const format = process.argv[4] ?? "bc7";
const PROTOCOL_VERSION = "2025-06-18";
const POLL_MS = 1000;

const token = await apiToken("smoke-mcp");
const http = createClient(baseUrl, token);
let nextId = 1;

/** One JSON-RPC request to /api/mcp. Reads a JSON body or the first SSE `data:` event. */
async function rpc(method: string, params: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/api/mcp`, {
    method: "POST",
    headers: {
      authorization: http.authorization,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status} ${text.slice(0, 300)}`);
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5)
    : text;
  const message = JSON.parse(json ?? "{}") as {
    result?: Record<string, unknown>;
    error?: unknown;
  };
  if (message.error) throw new Error(`${method}: ${JSON.stringify(message.error)}`);
  return message.result ?? {};
}

type ToolAnswer<T> = { isError: boolean; value: T; text: string };

async function callTool<T>(name: string, args: unknown): Promise<ToolAnswer<T>> {
  const result = await rpc("tools/call", { name, arguments: args });
  const content = result.content as Array<{ type: string; text: string }>;
  const text = content[0]?.text ?? "";
  const value = (result.structuredContent ?? safeJson(text)) as T;
  return { isError: result.isError === true, value, text };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function step<T>(label: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const value = await run();
  console.log(`ok    ${label} (${Date.now() - started} ms)`);
  return value;
}

await step("initialize", () =>
  rpc("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "smoke-mcp", version: "0" },
  }),
);

const tools = await step("tools/list", () => rpc("tools/list", {}));
const names = (tools.tools as Array<{ name: string }>).map((tool) => tool.name).sort();
console.log(`      tools: ${names.join(", ")}`);

const formats = await step("list_formats", () =>
  callTool<{ formats: unknown[] }>("list_formats", {}),
);
if (formats.isError) throw new Error(formats.text);

const bytes = readFileSync(resolve("test/fixtures", fixture));
const created = await step("create_upload", () =>
  callTool<UploadView>("create_upload", { fileName: fixture, size: bytes.length }),
);
if (created.isError) throw new Error(created.text);
// The part URLs are absolute over MCP; the HTTP client wants a path.
const partUrlTemplate = created.value.partUrlTemplate.replace(baseUrl, "");
await step("PUT parts over HTTP", () =>
  http.putParts({ ...created.value, partUrlTemplate }, bytes),
);

const completed = await step("complete_upload", () =>
  callTool<UploadView>("complete_upload", { uploadId: created.value.id }),
);
if (completed.isError) throw new Error(completed.text);
console.log(`      kind: ${completed.value.kind}`);

// A business-rule error must come back in the HTTP error shape.
const badFormat = await step("submit_job with an HDR format from an SDR source", () =>
  callTool<{ error?: { code: string; message: string } }>("submit_job", {
    inputs: [created.value.id],
    outputs: [{ format: "bc6h" }],
  }),
);
if (!badFormat.isError || !badFormat.value.error) {
  throw new Error(`expected a tool error, got ${badFormat.text}`);
}
console.log(`      ${badFormat.value.error.code}: ${badFormat.value.error.message}`);

// A shape error is refused by the SDK before our code runs, with zod's issues as text.
const badShape = await step("submit_job with an unknown field", () =>
  callTool("submit_job", { inputs: [created.value.id], outputs: [{ format }], colour: "red" }),
);
if (!badShape.isError) throw new Error(`expected a tool error, got ${badShape.text}`);
console.log(`      ${badShape.text.replace(/\s+/g, " ").slice(0, 160)}`);

const submitted = await step("submit_job", () =>
  callTool<JobView>("submit_job", { inputs: [created.value.id], outputs: [{ format }] }),
);
if (submitted.isError) throw new Error(submitted.text);

const finished = await step("get_job_status until done", async () => {
  for (;;) {
    const status = await callTool<JobView>("get_job_status", { jobId: submitted.value.id });
    if (status.value.status === "succeeded" || status.value.status === "failed") {
      return status.value;
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
});
if (finished.status !== "succeeded") throw new Error(`job failed: ${finished.error}`);

const result = await step("get_result", () =>
  callTool<{ downloadUrl: string; fileName: string; bytes: number }>("get_result", {
    jobId: submitted.value.id,
  }),
);
if (result.isError) throw new Error(result.text);

const download = await step("download", async () => {
  const response = await fetch(result.value.downloadUrl, {
    headers: { authorization: http.authorization },
  });
  return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
});
if (download.status !== 200 || download.bytes !== result.value.bytes) {
  throw new Error(`download ${download.status}, ${download.bytes} of ${result.value.bytes} bytes`);
}
console.log(`done  ${result.value.fileName}, ${download.bytes} bytes`);
