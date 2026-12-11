import { McpServer } from "@modelcontextprotocol/server";
import { listFormats } from "./catalog.ts";
import { resultExpiredError } from "./download.ts";
import { ApiError } from "./errors.ts";
import { getOwnedJob, resultFileName, submitJob, toJobView } from "./jobs.ts";
import { createUploadSchema, jobIdSchema, submitJobSchema, uploadIdSchema } from "./options.ts";
import { completeUpload, createUpload, toUploadView } from "./uploads.ts";

// The MCP tools (docs/SPEC.md 7). Each tool wraps the same service function and zod
// schema as its HTTP route, so the two interfaces cannot drift apart — including who
// owns what: every tool that names an upload or job checks the caller against the row's
// owner, and a foreign row answers exactly like a missing one (services/ownership.ts).
//
// Files never travel over MCP: create_upload answers with URLs the agent PUTs the
// parts to over plain HTTP, and get_result answers with the download URL.
//
// Errors: our own errors (ApiError) come back as tool errors carrying the same JSON as
// the HTTP API. Requests whose shape does not match the schema are refused by the SDK
// before our code runs; it answers with zod's list of issues as text (DECISIONS
// 2026-11-07).

/** What a tool call needs from the HTTP request it arrived in. */
export type McpContext = {
  /** The `sub` of the caller's token. */
  caller: string;
  /** The API's origin, for absolute part and result URLs, e.g. https://example.com */
  origin: string;
  uploads: R2Bucket;
};

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/** A tool answer: the object as JSON text, and as structured content for clients that read it. */
function ok(value: object): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: { ...value },
  };
}

/** Runs a tool body, turning an ApiError into a tool error with the HTTP error JSON. */
async function answer(body: () => Promise<object>): Promise<ToolResult> {
  try {
    return ok(await body());
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const errorBody = error.toBody();
    return {
      content: [{ type: "text", text: JSON.stringify(errorBody) }],
      structuredContent: errorBody,
      isError: true,
    };
  }
}

/** Builds a fresh server for one request: the handler is stateless (SPEC 7). */
export function buildMcpServer(context: McpContext): McpServer {
  const { caller, origin, uploads } = context;
  const server = new McpServer({ name: "paparazzi", version: "0.1.0" });

  server.registerTool(
    "list_formats",
    {
      description:
        "Every output format, its containers, which inputs it accepts, and the usage presets. " +
        "Read this first to pick a format.",
      annotations: { readOnlyHint: true },
    },
    () => answer(async () => listFormats()),
  );

  server.registerTool(
    "create_upload",
    {
      description:
        "Start uploading a source image. The answer gives the part size, the number of parts and " +
        "partUrlTemplate. PUT each part's bytes to partUrlTemplate with {n} replaced by the part " +
        "number (1-based), using the same Authorization header, then call complete_upload.",
      inputSchema: createUploadSchema,
    },
    (request) =>
      answer(async () => {
        const upload = await createUpload(caller, request, uploads);
        const view = toUploadView(upload);
        return { ...view, partUrlTemplate: `${origin}${view.partUrlTemplate}` };
      }),
  );

  server.registerTool(
    "complete_upload",
    {
      description:
        "Finish one of your uploads after every part was sent. Checks the size and works out " +
        "the file type from its bytes. Only complete uploads can be used in submit_job.",
      inputSchema: uploadIdSchema,
    },
    ({ uploadId }) =>
      answer(async () => toUploadView(await completeUpload(uploadId, caller, uploads))),
  );

  server.registerTool(
    "submit_job",
    {
      description:
        "Convert a complete upload into a GPU texture. inputs is [uploadId]; outputs is one output " +
        "spec (format or usage, plus options from list_formats). Returns the job; poll " +
        "get_job_status until status is succeeded or failed.",
      inputSchema: submitJobSchema,
    },
    (request) => answer(async () => withAbsoluteUrls(toJobView(await submitJob(caller, request)))),
  );

  server.registerTool(
    "get_job_status",
    {
      description:
        "One of your jobs: its status (queued, running, succeeded, failed), its step results, " +
        "and the error if it failed.",
      inputSchema: jobIdSchema,
      annotations: { readOnlyHint: true },
    },
    ({ jobId }) =>
      answer(async () => withAbsoluteUrls(toJobView(await getOwnedJob(jobId, caller)))),
  );

  server.registerTool(
    "get_result",
    {
      description:
        "Where to download one of your succeeded jobs: a URL to GET with the same " +
        "Authorization header (Range requests supported), its file name and size.",
      inputSchema: jobIdSchema,
      annotations: { readOnlyHint: true },
    },
    ({ jobId }) =>
      answer(async () => {
        const job = await getOwnedJob(jobId, caller);
        if (job.status === "expired") throw resultExpiredError(jobId);
        if (job.status !== "succeeded") {
          throw new ApiError("conflict", `Job ${jobId} is ${job.status}; it has no result.`);
        }
        return {
          jobId,
          downloadUrl: `${origin}/api/jobs/${jobId}/result`,
          fileName: resultFileName(job),
          bytes: job.outputBytes,
        };
      }),
  );

  function withAbsoluteUrls<T extends { resultUrl?: string }>(view: T): T {
    return view.resultUrl ? { ...view, resultUrl: `${origin}${view.resultUrl}` } : view;
  }

  return server;
}
