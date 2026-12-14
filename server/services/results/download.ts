import type { Job } from "../../../db/schema.ts";
import { ApiError } from "../data/errors.ts";
import { resultFileName, storedResults } from "../jobs/views.ts";
import { parseRange } from "./ranges.ts";
import { RETENTION_DAYS, isPast, retainedUntil } from "./retention.ts";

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

/**
 * Throws unless the job's files may be read: it succeeded and they are still kept. A
 * succeeded job past its retention period counts as expired before the sweeper says so.
 */
export function requireReadableResult(job: Job): void {
  if (job.status === "expired") throw resultExpiredError(job.id);
  if (job.status !== "succeeded") {
    throw new ApiError("conflict", `Job ${job.id} is ${job.status}; it has no result.`);
  }
  if (isPast(resultDeadline(job))) throw resultExpiredError(job.id);
}

/** When a succeeded job's files go. `updatedAt` is the time it finished. */
export function resultDeadline(job: Job): number {
  return retainedUntil("results", job.updatedAt);
}

/** The output number in a results URL: a plain whole number, or a 404. */
export function resultIndex(jobId: string, value: string): number {
  if (!/^\d{1,3}$/.test(value)) {
    throw new ApiError("not_found", `Job ${jobId} has no result "${value}".`);
  }
  return Number(value);
}

/** Builds the download response for one output of a succeeded job. */
export async function resultResponse(
  job: Job,
  rangeHeader: string | undefined,
  outputs: R2Bucket,
  index = 0,
): Promise<Response> {
  requireReadableResult(job);
  const result = storedResults(job)[index];
  if (!result) throw new ApiError("not_found", `Job ${job.id} has no result ${index}.`);
  const head = await outputs.head(result.key);
  if (!head) {
    throw new ApiError("not_found", `The result of job ${job.id} has expired or is missing.`);
  }

  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${resultFileName(job, index)}"`,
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

  const object = await outputs.get(result.key, range ? { range } : undefined);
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
