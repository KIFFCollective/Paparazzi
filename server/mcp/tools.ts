import { McpServer } from "@modelcontextprotocol/server";
import type { Permission, Principal } from "@kiffcollective/bouncer-core";
import type { Upload } from "../../db/schema.ts";
import { type CallerSource, callerCan, missingPermission } from "../edge/auth.ts";
import { TEXTURES_READ, TEXTURES_CONVERT } from "../edge/permissions.ts";
import { listFormats } from "../services/plan/catalog.ts";
import { downloadCommand, localFileName, uploadCommand } from "./commands.ts";
import { requireReadableResult, resultDeadline } from "../services/results/download.ts";
import { ApiError } from "../services/data/errors.ts";
import { inspectUpload } from "../services/uploads/inspect.ts";
import { type JobView, getOwnedJob, resultViews, toJobView } from "../services/jobs/views.ts";
import { submitJob } from "../services/jobs/submit.ts";
import { LINK_TTL_SECONDS, resultLinkId, signLink } from "../services/results/links.ts";
import {
  createUploadSchema,
  jobIdSchema,
  submitJobSchema,
  uploadIdSchema,
} from "../services/plan/schema.ts";
import type { Caller } from "../services/data/ownership.ts";
// One version for the package and the MCP server, until a release is tagged.
import pkg from "../../package.json" with { type: "json" };
import { MAX_OUTPUTS } from "../services/plan/limits.ts";
import { listPresets } from "../services/plan/presets.ts";
import { PREVIEW_OF_NOTES, readPreview } from "../services/results/preview.ts";
import { readPartsFromPrimary } from "../services/data/primary.ts";
import {
  type UploadView,
  completeUpload,
  createUpload,
  getOwnedUpload,
  refuseExpiredUpload,
  toUploadView,
  uploadDeadline,
} from "../services/uploads/uploads.ts";

// The MCP tools (docs/SPEC.md 7). Each tool wraps the same service function and zod
// schema as its HTTP route, so the two interfaces cannot drift apart, including who
// owns what: every tool that names an upload or job checks the caller against the row's
// owner and organization, and a foreign row answers exactly like a missing one (services/data/ownership.ts).
//
// Each tool also checks the same permission its HTTP route requires, through the same
// callerCan (server/edge/auth.ts): create_upload, complete_upload and submit_job need
// textures:convert, the read tools need textures:read. The MCP route itself requires
// no permission, so a read-only key can still call its read tools.
//
// Files never travel over MCP: create_upload answers with URLs the agent PUTs the
// parts to over plain HTTP, and get_result answers with the download URL. With
// LINK_SIGNING_SECRET set those URLs are signed (links.ts), so they work without the
// caller's token, and the answers carry the curl commands and the next step to take.
//
// Errors: our own errors (ApiError) come back as tool errors carrying the same JSON as
// the HTTP API. Requests whose shape does not match the schema are refused by the SDK
// before our code runs; it answers with zod's list of issues as text (DECISIONS
// 2026-11-07).

/** What a tool call needs from the HTTP request it arrived in. */
type McpContext = {
  /** Whose uploads and jobs the tools reach, and who they create them for. */
  caller: Caller;
  /**
   * The mode that authenticated the caller, as the gate decided it, never inferred
   * from the principal. Token mode grants every permission; Bouncer mode without a
   * principal refuses.
   */
  authMode: CallerSource;
  /** The caller's principal. Null in token mode, which grants every permission. */
  principal: Principal | null;
  /** The API's origin, for absolute part and result URLs, e.g. https://example.com */
  origin: string;
  uploads: R2Bucket;
  outputs: () => R2Bucket;
  /** The Cloudflare Images binding, used by inspect_upload. */
  images: unknown;
  /** The signed-link secret. Undefined: URLs need the Authorization header. */
  linkSecret?: string;
};

const MINUTES = LINK_TTL_SECONDS / 60;

/** The whole flow, sent to the client at initialize when signed links are on. */
const INSTRUCTIONS =
  "Paparazzi converts images into GPU textures. Files move over plain HTTP, not through " +
  "MCP, using signed URLs that need no token or header: never ask the user for one. " +
  "1) create_upload with the file's name and exact size in bytes, then run the returned " +
  "command in a POSIX shell (copy the file to the name in the command if it differs). 2) complete_upload. 3) submit_job (list_formats shows the choices, list_presets the named defaults). " +
  "4) Call get_job_status every few seconds until status is succeeded or failed; " +
  "get_preview then shows a small picture of the result. " +
  "5) get_result, then run the returned command. " +
  "If a job or result has warnings, tell the user each one. " +
  `Links expire after ${MINUTES} minutes: call refresh_upload_links (uploads) or get_result ` +
  "(downloads) for new ones. Without a shell or another way to make HTTP requests you " +
  "cannot upload: say so and give the user the command to run. A download link also works " +
  "in the user's browser, so you can give it to them.";

/** Part numbers 1 to `count`. */
function partNumbers(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index + 1);
}

/** Refuses a tool call whose caller lacks `permission`, exactly as the HTTP route would. */
function requirePermission(context: McpContext, permission: Permission): void {
  if (!callerCan(context.authMode, context.principal, permission)) {
    throw missingPermission(permission);
  }
}

type ToolResult = {
  content: Array<
    { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
  >;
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
  return guard(async () => ok(await body()));
}

/** The error handling of `answer`, for a tool that builds its own content. */
async function guard(body: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await body();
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
  const { caller, origin, uploads, linkSecret } = context;
  const server = new McpServer(
    { name: "paparazzi", version: pkg.version },
    linkSecret ? { instructions: INSTRUCTIONS } : undefined,
  );

  server.registerTool(
    "list_formats",
    {
      description:
        "Every output format, its containers, which inputs it accepts, and the usage presets. " +
        "Read this first to pick a format.",
      annotations: { readOnlyHint: true },
    },
    () =>
      answer(async () => {
        requirePermission(context, TEXTURES_READ);
        return listFormats();
      }),
  );

  server.registerTool(
    "list_presets",
    {
      description:
        "Named defaults for an output (unity, godot, web-ktx2). Set preset on a submit_job " +
        "output; options you set yourself override it.",
      annotations: { readOnlyHint: true },
    },
    () =>
      answer(async () => {
        requirePermission(context, TEXTURES_READ);
        return listPresets();
      }),
  );

  server.registerTool(
    "create_upload",
    {
      description: linkSecret
        ? "Start uploading a source image: give its file name and exact size in bytes " +
          "(`wc -c < FILE`). The answer has a ready-to-run curl command in `command`; run it " +
          "in the folder holding the file. If the command names a different file, copy yours " +
          "to that name; do not paste a path or file name into the command. Then call " +
          "complete_upload. No token or header is needed: the URL is signed and expires " +
          `after ${MINUTES} minutes (refresh_upload_links gives a new one). The commands are ` +
          "for a POSIX shell; in PowerShell use curl.exe for the one-line command, and Git " +
          "Bash for a multi-part one. Without a shell, give the user the command to run."
        : "Start uploading a source image. The answer gives the part size, the number of parts and " +
          "partUrlTemplate. PUT each part's bytes to partUrlTemplate with {n} replaced by the part " +
          "number (1-based), using the same Authorization header, then call complete_upload.",
      inputSchema: createUploadSchema,
    },
    (request) =>
      answer(async () => {
        requirePermission(context, TEXTURES_CONVERT);
        const upload = await createUpload(caller, request, uploads);
        const view = toUploadView(upload);
        if (!linkSecret) return { ...view, partUrlTemplate: `${origin}${view.partUrlTemplate}` };
        return signedUpload(linkSecret, upload, partNumbers(view.partCount));
      }),
  );

  // Only useful with signed links: the plain URL never expires.
  if (linkSecret) {
    server.registerTool(
      "refresh_upload_links",
      {
        description:
          "New upload links for one of your open uploads, after the old ones expired or a " +
          "command stopped part way. The returned command sends only the parts still " +
          "missing. Do not call create_upload again for the same file.",
        inputSchema: uploadIdSchema,
      },
      ({ uploadId }) =>
        answer(async () => {
          requirePermission(context, TEXTURES_CONVERT);
          const upload = await getOwnedUpload(uploadId, caller);
          refuseExpiredUpload(upload);
          if (upload.status !== "open") {
            throw new ApiError(
              "conflict",
              `Upload ${uploadId} is ${upload.status}; only open uploads take parts.`,
            );
          }
          const stored = new Set(
            (await readPartsFromPrimary(uploadId)).map((part) => part.partNumber),
          );
          const missing = partNumbers(upload.partCount).filter((n) => !stored.has(n));
          return signedUpload(linkSecret, upload, missing);
        }),
    );
  }

  server.registerTool(
    "complete_upload",
    {
      description:
        "Finish one of your uploads after every part was sent. Checks the size and works out " +
        "the file type from its bytes. Only complete uploads can be used in submit_job.",
      inputSchema: uploadIdSchema,
    },
    ({ uploadId }) =>
      answer(async () => {
        requirePermission(context, TEXTURES_CONVERT);
        const view = toUploadView(await completeUpload(uploadId, caller, uploads));
        if (!linkSecret) return view;
        const { partUrlTemplate: _done, ...done } = view;
        return { ...done, nextStep: `Call submit_job with inputs ["${view.id}"].` };
      }),
  );

  server.registerTool(
    "inspect_upload",
    {
      description:
        "What one of your complete uploads holds, at once and without converting it: file " +
        "type, dynamic range, size in bytes and, for PNG, JPEG, GIF, WebP and AVIF files up to " +
        "20 MB, width and height. alpha and frames appear only when the file's header says so. " +
        "`notes` explains anything missing.",
      inputSchema: uploadIdSchema,
      annotations: { readOnlyHint: true },
    },
    ({ uploadId }) =>
      answer(async () => {
        requirePermission(context, TEXTURES_READ);
        return inspectUpload(uploadId, caller, uploads, context.images);
      }),
  );

  server.registerTool(
    "submit_job",
    {
      description:
        `Convert a complete upload into GPU textures. inputs is [uploadId]; outputs is 1 to ${MAX_OUTPUTS} ` +
        "output specs (format or usage, plus options from list_formats, or a preset from " +
        "list_presets), each giving one file; web-ktx2 with no format gives two. quality " +
        "changes nothing for some formats (list_formats says which; the job warns). Returns the " +
        "job; poll get_job_status until status is succeeded or failed.",
      inputSchema: submitJobSchema,
    },
    (request) =>
      answer(async () => {
        requirePermission(context, TEXTURES_CONVERT);
        return presentJob(toJobView(await submitJob(caller, request, "mcp")));
      }),
  );

  server.registerTool(
    "get_job_status",
    {
      description:
        "One of your jobs: its status (queued, running, succeeded, failed), its step results, " +
        "and the error if it failed. If it has warnings, tell the user each one. To wait for a job, call this every few seconds until " +
        "status is succeeded or failed.",
      inputSchema: jobIdSchema,
      annotations: { readOnlyHint: true },
    },
    ({ jobId }) =>
      answer(async () => {
        requirePermission(context, TEXTURES_READ);
        return presentJob(toJobView(await getOwnedJob(jobId, caller)));
      }),
  );

  server.registerTool(
    "get_preview",
    {
      description:
        "A small WebP picture of the first output of one of your succeeded jobs. `of` says what " +
        'it shows: "texture" is the encoded texture, decoded (BC1, BC2, BC3, BC4, BC5, BC7 and ' +
        "RGBA8 in DDS, and ASTC LDR in KTX2 up to 2048 pixels without zlib); " +
        '"source" is the image given to the encoder (every other output), which shows no ' +
        "compression artifacts. Tell the user which one it is.",
      inputSchema: jobIdSchema,
      annotations: { readOnlyHint: true },
    },
    ({ jobId }) =>
      guard(async () => {
        requirePermission(context, TEXTURES_READ);
        const preview = await readPreview(await getOwnedJob(jobId, caller), context.outputs());
        const answered = ok({
          jobId,
          of: preview.of,
          note: PREVIEW_OF_NOTES[preview.of],
          bytes: preview.bytes.byteLength,
        });
        const data = Buffer.from(preview.bytes).toString("base64");
        answered.content.push({ type: "image", data, mimeType: "image/webp" });
        return answered;
      }),
  );

  server.registerTool(
    "get_result",
    {
      description: linkSecret
        ? "Download the files of one of your succeeded jobs (tell the user any warnings in the " +
          "answer). `results` lists every output, each with a ready-to-run curl command, a " +
          "signed downloadUrl that needs no token or header (it also opens in a browser), " +
          "the file name and size. The top-level fields repeat the first output. Links expire " +
          `after ${MINUTES} minutes; call this again for new ones. Range requests are supported ` +
          "(curl -C -)."
        : "Where to download the files of one of your succeeded jobs: `results` lists every " +
          "output with a URL to GET with the same Authorization header (Range requests " +
          "supported), its file name and size. Tell the user any warnings in the answer.",
      inputSchema: jobIdSchema,
      annotations: { readOnlyHint: true },
    },
    ({ jobId }) =>
      answer(async () => {
        requirePermission(context, TEXTURES_READ);
        const job = await getOwnedJob(jobId, caller);
        requireReadableResult(job);
        const files = resultViews(job);
        if (files.length === 0) {
          throw new ApiError("not_found", `The result of job ${jobId} is missing.`);
        }
        const results = await Promise.all(
          files.map(async ({ resultUrl, ...file }) => {
            // The first output keeps the /result URL.
            const path = file.index === 0 ? `/api/jobs/${jobId}/result` : resultUrl;
            const downloadUrl = `${origin}${path}`;
            if (!linkSecret) return { ...file, downloadUrl };
            const signedId = resultLinkId(jobId, file.index === 0 ? undefined : file.index);
            const link = await signLink(
              linkSecret,
              "get-result",
              signedId,
              job.owner,
              Date.now(),
              resultDeadline(job),
            );
            const signedUrl = `${downloadUrl}?${link.query}`;
            return {
              ...file,
              downloadUrl: signedUrl,
              command: downloadCommand(file.fileName, signedUrl),
              linksExpireAt: link.expiresAt,
            };
          }),
        );
        const { index: _first, ...first } = results[0];
        const answered = { jobId, ...first, results, warnings: toJobView(job).warnings };
        if (!linkSecret) return answered;
        const which = results.length > 1 ? "each command in results" : "command";
        return {
          ...answered,
          nextStep:
            `Run ${which} to save the file. Without a shell, give the user the downloadUrl to ` +
            "open in a browser. If a link has expired, call get_result again.",
        };
      }),
  );

  /** The answer for create_upload and refresh_upload_links when links are signed. */
  // `owner` is the row's, not the caller's: in an organization they can differ, and the
  // link is verified against the row (server/edge/auth.ts).
  async function signedUpload(secret: string, upload: Upload, parts: number[]) {
    const view: UploadView = toUploadView(upload);
    const link = await signLink(
      secret,
      "put-parts",
      view.id,
      upload.owner,
      Date.now(),
      uploadDeadline(upload),
    );
    const urlTemplate = `${origin}${view.partUrlTemplate}?${link.query}`;
    const answered = { ...view, partUrlTemplate: urlTemplate, linksExpireAt: link.expiresAt };
    if (parts.length === 0) {
      return { ...answered, nextStep: "Every part is stored. Call complete_upload." };
    }
    const localName = localFileName(view.fileName, view.id);
    const fileStep =
      localName === view.fileName
        ? `The command reads "${localName}" from the current folder; if your file is ` +
          "elsewhere, run it in that folder."
        : `The file name has characters that are not safe in a shell, so the command reads ` +
          `"${localName}": copy your file to that name with a file tool, without putting the ` +
          "original name in a shell command.";
    return {
      ...answered,
      command: uploadCommand({ ...view, urlTemplate, parts }),
      nextStep:
        `Run command in a shell, then call complete_upload with uploadId "${view.id}". ` +
        `${fileStep} ` +
        "If the link expires first, call refresh_upload_links.",
    };
  }

  /**
   * A job as the tools show it. With signed links, the plain resultUrl would need a token
   * the agent may not have, so it is replaced by what to call next.
   */
  function presentJob(view: JobView) {
    if (!linkSecret) {
      if (!view.resultUrl) return view;
      const results = view.results?.map((r) => ({ ...r, resultUrl: `${origin}${r.resultUrl}` }));
      return { ...view, resultUrl: `${origin}${view.resultUrl}`, results };
    }
    const { resultUrl: _needsHeader, results: _alsoNeedHeader, ...job } = view;
    const nextStep =
      job.status === "succeeded"
        ? "Call get_result to get the download command."
        : job.status === "queued" || job.status === "running"
          ? "Wait about 5 seconds, then call get_job_status again."
          : undefined;
    return nextStep ? { ...job, nextStep } : job;
  }

  return server;
}
