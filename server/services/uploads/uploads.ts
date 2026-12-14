import { and, db, eq, lt, sql } from "void/db";
import { type Upload, uploadParts, uploads } from "../../../db/schema.ts";
import { ApiError, invalidField } from "../data/errors.ts";
import { newId } from "../data/ids.ts";
import { PART_SIZE } from "../plan/limits.ts";
import { expectedPartLength, partCountFor } from "./multipart.ts";
import type { CreateUploadRequest } from "../plan/schema.ts";
import { type Caller, ownedUpload } from "../data/ownership.ts";
import { primarySql, readPartsFromPrimary } from "../data/primary.ts";
import { isPast, retainedUntil, retentionSeconds } from "../results/retention.ts";
import { SNIFF_BYTES, sniffInput } from "./sniff.ts";

// Multipart uploads through the Worker (docs/SPEC.md 7.1). The client asks for an
// upload, sends each part with PUT, then completes it. R2 holds the bytes; D1 holds
// the upload's state and every part's etag, because R2 does not track them for us.
//
// Every status change is a conditional UPDATE that names the status it expects.

type Bucket = R2Bucket;

export type UploadView = {
  id: string;
  status: Upload["status"];
  fileName: string;
  size: number;
  partSize: number;
  partCount: number;
  /** Where to PUT part `n` (1-based), relative to the API host. */
  partUrlTemplate: string;
  kind?: string;
  dynamicRange?: string;
};

export function toUploadView(upload: Upload): UploadView {
  const view: UploadView = {
    id: upload.id,
    status: upload.status,
    fileName: upload.fileName,
    size: upload.size,
    partSize: upload.partSize,
    partCount: upload.partCount,
    partUrlTemplate: `/api/uploads/${upload.id}/parts/{n}`,
  };
  if (upload.kind) view.kind = upload.kind;
  if (upload.dynamicRange) view.dynamicRange = upload.dynamicRange;
  return view;
}

export async function createUpload(
  caller: Caller,
  request: CreateUploadRequest,
  bucket: Bucket,
): Promise<Upload> {
  const id = newId();
  // The server picks the key, so nothing the client sends ends up in a path.
  const objectKey = `uploads/${id}/input`;
  const multipart = await bucket.createMultipartUpload(objectKey);
  const [row] = await db
    .insert(uploads)
    .values({
      id,
      owner: caller.id,
      orgId: caller.orgId,
      status: "open",
      fileName: request.fileName,
      size: request.size,
      partSize: PART_SIZE,
      partCount: partCountFor(request.size),
      objectKey,
      r2UploadId: multipart.uploadId,
    })
    .returning();
  return row;
}

/**
 * The upload row for a caller who may reach it, on the primary so a state change just recorded answers
 * on the next request. A missing upload and a foreign upload are the same 404
 * (ownership.ts).
 */
export async function getOwnedUpload(id: string, caller: Caller): Promise<Upload> {
  return ownedUpload(primarySql(), id, caller);
}

/** When R2 drops what an upload holds: its parts while open, its file once complete. */
export function uploadDeadline(upload: Upload): number {
  // updatedAt is the completion time of a complete upload (see expireUploads below).
  return upload.status === "complete"
    ? retainedUntil("uploads", upload.updatedAt)
    : retainedUntil("unfinishedUploads", upload.createdAt);
}

/** Refuses an upload that expired, including one the sweeper has not marked yet. */
export function refuseExpiredUpload(upload: Upload): void {
  const live = upload.status === "open" || upload.status === "complete";
  if (upload.status === "expired" || (live && isPast(uploadDeadline(upload)))) {
    throw new ApiError("conflict", `Upload ${upload.id} has expired. Create a new upload.`);
  }
}

/**
 * Stores one part. `contentLength` must match the part's expected size exactly: R2
 * needs every part but the last to be the same size, and a stream of known length.
 */
export async function uploadPart(
  id: string,
  caller: Caller,
  partNumber: number,
  contentLength: number | undefined,
  body: ReadableStream | null,
  bucket: Bucket,
): Promise<{ partNumber: number }> {
  const upload = await getOwnedUpload(id, caller);
  refuseExpiredUpload(upload);
  if (upload.status !== "open") {
    throw new ApiError(
      "conflict",
      `Upload ${id} is ${upload.status}; parts can only be added while it is open.`,
    );
  }
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > upload.partCount) {
    throw invalidField(
      "partNumber",
      `Part numbers run from 1 to ${upload.partCount} for this upload.`,
    );
  }
  const expected = expectedPartLength(upload.size, upload.partSize, partNumber);
  if (contentLength !== expected) {
    throw invalidField(
      "Content-Length",
      `Part ${partNumber} must be exactly ${expected} bytes, with a Content-Length header.`,
    );
  }
  if (!body) throw invalidField("body", "Send the part's bytes as the request body.");

  let etag: string;
  try {
    const multipart = bucket.resumeMultipartUpload(upload.objectKey, upload.r2UploadId);
    ({ etag } = await multipart.uploadPart(partNumber, body));
  } catch (error) {
    // resumeMultipartUpload does not check that the upload exists, so a missing or
    // expired upload only shows up here (SPEC 7.1).
    throw new ApiError("conflict", `R2 rejected part ${partNumber}: ${errorText(error)}`);
  }

  // A retried part replaces the etag of the earlier attempt.
  await db
    .insert(uploadParts)
    .values({ uploadId: id, partNumber, etag })
    .onConflictDoUpdate({
      target: [uploadParts.uploadId, uploadParts.partNumber],
      set: { etag },
    });
  return { partNumber };
}

/**
 * Finishes the R2 upload, checks the size, then sniffs the first bytes. Files that are
 * not an accepted image type are deleted and the upload is marked aborted.
 */
export async function completeUpload(id: string, caller: Caller, bucket: Bucket): Promise<Upload> {
  // The caller is part of the read, so completing someone else's upload looks like
  // completing one that is not there (ownership.ts).
  const upload = await ownedUpload(primarySql(), id, caller);
  refuseExpiredUpload(upload);
  if (upload.status !== "open") {
    throw new ApiError("conflict", `Upload ${id} is already ${upload.status}.`);
  }

  const parts = await readPartsFromPrimary(id);
  const have = new Set(parts.map((part) => part.partNumber));
  const missing = [];
  for (let n = 1; n <= upload.partCount; n++) if (!have.has(n)) missing.push(n);
  if (missing.length > 0) {
    const shown = missing.slice(0, 20).join(", ") + (missing.length > 20 ? ", ..." : "");
    throw invalidField("parts", `Parts still missing: ${shown}.`);
  }

  const multipart = bucket.resumeMultipartUpload(upload.objectKey, upload.r2UploadId);
  let object: R2Object;
  try {
    object = await multipart.complete(parts);
  } catch (error) {
    throw new ApiError("conflict", `R2 could not complete upload ${id}: ${errorText(error)}`);
  }

  if (object.size !== upload.size) {
    await rejectUpload(upload, bucket);
    throw invalidField(
      "size",
      `The parts add up to ${object.size} bytes, but the upload was created for ${upload.size}.`,
    );
  }

  const head = await readHead(bucket, upload.objectKey, upload.size);
  const sniffed = sniffInput(head, upload.fileName, upload.size);
  if (!sniffed.ok) {
    await rejectUpload(upload, bucket);
    throw new ApiError("unsupported_input", sniffed.reason);
  }

  const [row] = await db
    .update(uploads)
    .set({
      status: "complete",
      kind: sniffed.kind,
      dynamicRange: sniffed.dynamicRange,
      mayBeAnimated: sniffed.mayBeAnimated,
      updatedAt: sql`(unixepoch())`,
    })
    .where(and(eq(uploads.id, id), eq(uploads.status, "open")))
    .returning();
  if (!row) throw new ApiError("conflict", `Upload ${id} changed while it was being completed.`);
  return row;
}

/** Aborts an open upload the caller may reach. Completed uploads are left to expire. */
export async function abortUpload(id: string, caller: Caller, bucket: Bucket): Promise<Upload> {
  const upload = await getOwnedUpload(id, caller);
  if (upload.status !== "open") {
    throw new ApiError(
      "conflict",
      `Upload ${id} is ${upload.status}; only open uploads can be aborted.`,
    );
  }
  await bucket.resumeMultipartUpload(upload.objectKey, upload.r2UploadId).abort();
  const [row] = await db
    .update(uploads)
    .set({ status: "aborted", updatedAt: sql`(unixepoch())` })
    .where(and(eq(uploads.id, id), eq(uploads.status, "open")))
    .returning();
  if (!row) throw new ApiError("conflict", `Upload ${id} changed while it was being aborted.`);
  return row;
}

/**
 * Marks uploads whose bytes R2 has deleted (or soon will) as `expired`: completed ones
 * past the upload retention period, counted from completion, and open ones past the
 * unfinished-upload period, whose multipart upload R2 aborts. Called by the sweeper.
 * A job submitted against an expired upload is refused at submit.
 */
export async function expireOldUploads(): Promise<{ complete: string[]; open: string[] }> {
  const complete = await expireUploads("complete", retentionSeconds("uploads"));
  const open = await expireUploads("open", retentionSeconds("unfinishedUploads"));
  return { complete, open };
}

async function expireUploads(from: "complete" | "open", ageSeconds: number): Promise<string[]> {
  // updated_at is the completion time for complete uploads and the creation time for
  // open ones (parts are stored in upload_parts, which leaves the upload row alone).
  const expired = await db
    .update(uploads)
    .set({ status: "expired", updatedAt: sql`(unixepoch())` })
    .where(and(eq(uploads.status, from), lt(uploads.updatedAt, sql`(unixepoch() - ${ageSeconds})`)))
    .returning({ id: uploads.id });
  return expired.map((row) => row.id);
}

/** Reads the first bytes with a ranged get, for sniffing. */
async function readHead(bucket: Bucket, key: string, size: number): Promise<Uint8Array> {
  const object = await bucket.get(key, {
    range: { offset: 0, length: Math.min(SNIFF_BYTES, size) },
  });
  if (!object) throw new ApiError("conflict", "The completed upload is missing from storage.");
  return new Uint8Array(await object.arrayBuffer());
}

/** Deletes a completed object that will not be used, and marks the upload aborted. */
async function rejectUpload(upload: Upload, bucket: Bucket): Promise<void> {
  await bucket.delete(upload.objectKey);
  await db
    .update(uploads)
    .set({ status: "aborted", updatedAt: sql`(unixepoch())` })
    .where(and(eq(uploads.id, upload.id), eq(uploads.status, "open")));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
