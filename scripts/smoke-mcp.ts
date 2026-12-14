// Runs one conversion through the MCP endpoint, the way an agent would: list_formats,
// create_upload, PUT the parts over HTTP, complete_upload, submit_job, poll
// get_job_status, get_result, then download the file. Also checks that a bad request
// comes back as a readable tool error. When the server has LINK_SIGNING_SECRET, the file
// moves over the signed URLs with no Authorization header, and refresh_upload_links is
// checked before the parts are sent. Manual script, never in CI.
//
// Expiry takes days, so it cannot be provoked from here. To check that expired things are
// refused on use, set SMOKE_EXPIRED_UPLOAD_ID and SMOKE_EXPIRED_JOB_ID to an upload and a
// job of the same caller that are past their retention time (docs/SPEC.md 6.1).
//
//   node scripts/smoke-mcp.ts http://localhost:5173 [fixture] [format]
//
// The key comes from PAPARAZZI_API_KEY (scripts/api-client.ts, which also covers
// token mode). scripts/smoke-mcp-oauth.ts covers signing in through OAuth.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type JobView, type UploadView, apiCredential, createClient } from "./api-client.ts";
import { createMcpClient } from "./mcp-client.ts";

const baseUrl = process.argv[2] ?? "http://localhost:5173";
const fixture = process.argv[3] ?? "brick_512.png";
const format = process.argv[4] ?? "bc7";
const POLL_MS = 1000;

const http = createClient(baseUrl, await apiCredential("smoke-mcp"));
const { rpc, initialize, callTool } = createMcpClient(baseUrl, http.authorization);

async function step<T>(label: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const value = await run();
  console.log(`ok    ${label} (${Date.now() - started} ms)`);
  return value;
}

await step("initialize", () => initialize("smoke-mcp"));

const tools = await step("tools/list", () => rpc("tools/list", {}));
const names = (tools.tools as Array<{ name: string }>).map((tool) => tool.name).sort();
console.log(`      tools: ${names.join(", ")}`);

const formats = await step("list_formats", () =>
  callTool<{ formats: unknown[] }>("list_formats", {}),
);
if (formats.isError) throw new Error(formats.text);

const presets = await step("list_presets", () => callTool<object>("list_presets", {}));
if (presets.isError) throw new Error(presets.text);

/** A tool that must refuse, with the reason printed. */
async function refused(label: string, name: string, args: unknown): Promise<void> {
  const answer = await step(label, () => callTool(name, args));
  if (!answer.isError) throw new Error(`expected a tool error, got ${answer.text}`);
  console.log(`      ${answer.text.replace(/\s+/g, " ").slice(0, 160)}`);
}

const expiredUpload = process.env.SMOKE_EXPIRED_UPLOAD_ID;
if (expiredUpload) {
  const uploadId = expiredUpload;
  await refused("inspect_upload on an expired upload", "inspect_upload", { uploadId });
  await refused("complete_upload on an expired upload", "complete_upload", { uploadId });
  await refused("submit_job on an expired upload", "submit_job", {
    inputs: [uploadId],
    outputs: [{ format }],
  });
}
const expiredJob = process.env.SMOKE_EXPIRED_JOB_ID;
if (expiredJob) {
  await refused("get_result on an expired job", "get_result", { jobId: expiredJob });
  await refused("get_preview on an expired job", "get_preview", { jobId: expiredJob });
}
if (!expiredUpload || !expiredJob)
  console.log("skip  some expiry checks (see the top of the script)");

const bytes = readFileSync(resolve("test/fixtures", fixture));
const created = await step("create_upload", () =>
  callTool<UploadView>("create_upload", { fileName: fixture, size: bytes.length }),
);
if (created.isError) throw new Error(created.text);
// With signed links, the URLs carry their own proof and no header is sent.
const signed = created.value.partUrlTemplate.includes("signature=");
// The tool exists only with signed links. Its new URLs replace the first ones.
if (signed) {
  const refreshed = await step("refresh_upload_links", () =>
    callTool<UploadView>("refresh_upload_links", { uploadId: created.value.id }),
  );
  if (refreshed.isError || !refreshed.value.partUrlTemplate.includes("signature=")) {
    throw new Error(`expected new signed links, got ${refreshed.text}`);
  }
  created.value.partUrlTemplate = refreshed.value.partUrlTemplate;
}
await step(`PUT parts over HTTP (${signed ? "signed URLs" : "with the header"})`, async () => {
  const { partCount, partSize, partUrlTemplate } = created.value;
  if (!signed) {
    // The part URLs are absolute over MCP; the HTTP client wants a path.
    const template = partUrlTemplate.replace(baseUrl, "");
    return http.putParts({ ...created.value, partUrlTemplate: template }, bytes);
  }
  for (let n = 1; n <= partCount; n++) {
    const response = await fetch(partUrlTemplate.replace("{n}", String(n)), {
      method: "PUT",
      body: new Uint8Array(bytes.subarray((n - 1) * partSize, n * partSize)),
    });
    if (!response.ok) throw new Error(`part ${n}: ${response.status} ${await response.text()}`);
  }
});

const completed = await step("complete_upload", () =>
  callTool<UploadView>("complete_upload", { uploadId: created.value.id }),
);
if (completed.isError) throw new Error(completed.text);
console.log(`      kind: ${completed.value.kind}`);

const inspected = await step("inspect_upload", () =>
  callTool<{ width?: number; notes: string[] }>("inspect_upload", { uploadId: created.value.id }),
);
if (inspected.isError) throw new Error(inspected.text);
console.log(`      width ${inspected.value.width ?? "unknown"}`);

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

const preview = await step("get_preview", () =>
  callTool<{ of: string; bytes: number }>("get_preview", { jobId: submitted.value.id }),
);
if (preview.isError) throw new Error(preview.text);
console.log(`      shows the ${preview.value.of}, ${preview.value.bytes} bytes`);

const result = await step("get_result", () =>
  callTool<{ downloadUrl: string; fileName: string; bytes: number }>("get_result", {
    jobId: submitted.value.id,
  }),
);
if (result.isError) throw new Error(result.text);

const download = await step("download", async () => {
  const headers: Record<string, string> = signed ? {} : { authorization: http.authorization };
  const response = await fetch(result.value.downloadUrl, { headers });
  return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
});
if (download.status !== 200 || download.bytes !== result.value.bytes) {
  throw new Error(`download ${download.status}, ${download.bytes} of ${result.value.bytes} bytes`);
}
console.log(`done  ${result.value.fileName}, ${download.bytes} bytes`);
