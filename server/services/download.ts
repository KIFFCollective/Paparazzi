import type { Job } from "../../db/schema.ts";
import { ApiError } from "./errors.ts";
import { resultFileName } from "./jobs.ts";
import { parseRange } from "./ranges.ts";
import { RETENTION_DAYS } from "./retention.ts";

// Serving a finished output (docs/SPEC.md 7.1, Downloads). Outputs are untrusted bytes
// from the client's point of view, so they always go out as attachments with `nosniff`.
// Single byte ranges are supported so clients can resume big downloads.

/** The answer for a result past its retention period (retention.ts). */
export function resultExpiredError(jobId: string): ApiError {
  return new ApiError(
    "not_found",
    `The result of job ${jobId} has expired: results are kept for ` +
      `${RETENTION_DAYS.results} days. Submit the job again to get a new one.`,
  );
}

/** Builds the download response for a succeeded job. */
export async function resultResponse(
  job: Job,
  rangeHeader: string | undefined,
  outputs: R2Bucket,
): Promise<Response> {
  if (job.status === "expired") throw resultExpiredError(job.id);
  if (job.status !== "succeeded" || !job.outputKey) {
    throw new ApiError(
      "conflict",
      `Job ${job.id} is ${job.status}; there is no result to download.`,
    );
  }
  const head = await outputs.head(job.outputKey);
  if (!head) {
    throw new ApiError("not_found", `The result of job ${job.id} has expired or is missing.`);
  }

  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${resultFileName(job)}"`,
    "X-Content-Type-Options": "nosniff",
    // A result belongs to one owner, and its URL may carry a signature.
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
    ETag: head.httpEtag,
  });

  const range = parseRange(rangeHeader, head.size);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }

  const object = await outputs.get(job.outputKey, range ? { range } : undefined);
  if (!object) {
    throw new ApiError("not_found", `The result of job ${job.id} has expired or is missing.`);
  }
  if (!range) {
    headers.set("Content-Length", String(head.size));
    return new Response(object.body, { status: 200, headers });
  }
  headers.set("Content-Length", String(range.length));
  headers.set(
    "Content-Range",
    `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`,
  );
  return new Response(object.body, { status: 206, headers });
}
