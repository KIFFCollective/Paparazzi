import type { Job } from "../../../db/schema.ts";
import { ApiError } from "../data/errors.ts";
import { ownedJob, type Caller, type StepResult, type StoredResult } from "../data/ownership.ts";
import { primarySql } from "../data/primary.ts";
import type { ResolvedOutput, SourceInfo } from "../plan/resolve.ts";
import { WARNING_PREFIX } from "../plan/warnings.ts";

// Reading a job: fetching a caller's own, and the shapes callers are shown.

/**
 * A job for a caller who may reach it, on the primary so a job just submitted answers on the next
 * request. A missing job and a foreign job are the same 404 (ownership.ts).
 */
export async function getOwnedJob(id: string, caller: Caller): Promise<Job> {
  return ownedJob(primarySql(), id, caller);
}

export type JobView = {
  id: string;
  status: Job["status"];
  inputs: string[];
  outputs: ResolvedOutput[];
  notes: string[];
  /** Problems the caller should know about before using the result. */
  warnings?: string[];
  /** Present once the job succeeded: the first output's. Relative to the API host. */
  resultUrl?: string;
  outputBytes?: number;
  /** Present once the job succeeded: every output, in the order of `outputs`. */
  results?: ResultView[];
  error?: string;
  steps?: StepResult[];
  createdAt: number;
  updatedAt: number;
};

export function toJobView(job: Job): JobView {
  const notes: string[] = JSON.parse(job.notes);
  const warnings = notes.filter((note) => note.startsWith(WARNING_PREFIX));
  const view: JobView = {
    id: job.id,
    status: job.status,
    inputs: JSON.parse(job.inputs),
    outputs: JSON.parse(job.outputs),
    notes: notes.filter((note) => !note.startsWith(WARNING_PREFIX)),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
  if (job.status === "succeeded") {
    view.resultUrl = `/api/jobs/${job.id}/result`;
    if (job.outputBytes !== null) view.outputBytes = job.outputBytes;
    view.results = resultViews(job);
  }
  if (warnings.length > 0) view.warnings = warnings;
  if (job.error) view.error = job.error;
  if (job.steps) view.steps = JSON.parse(job.steps);
  return view;
}

/** The facts the consumer needs to plan and run a job. */
export function jobPlan(job: Job): { source: SourceInfo; outputs: ResolvedOutput[] } {
  return { source: JSON.parse(job.source), outputs: JSON.parse(job.outputs) };
}

/** The stored files of a succeeded job, in the order of its outputs. */
export function storedResults(job: Job): StoredResult[] {
  if (job.results) return JSON.parse(job.results);
  // A row finished before jobs could write several outputs.
  if (!job.outputKey) return [];
  return [{ key: job.outputKey, bytes: job.outputBytes ?? 0 }];
}

/**
 * The download file name: the job ID and the container's extension, with the output's
 * number after the first so that one job's files never share a name.
 */
export function resultFileName(job: Job, index = 0): string {
  const output = jobPlan(job).outputs[index];
  if (!output) throw new ApiError("not_found", `Job ${job.id} has no result ${index}.`);
  const number = index === 0 ? "" : `-${index}`;
  const wrapper = output.compression === "lzma" ? ".lzma" : "";
  return `${job.id}${number}.${output.container}${wrapper}`;
}

export type ResultView = {
  index: number;
  format: string;
  fileName: string;
  bytes: number;
  /** Relative to the API host. */
  resultUrl: string;
};

export function resultViews(job: Job): ResultView[] {
  const { outputs } = jobPlan(job);
  // A stored file with no output to describe it is left out, not a crash.
  return storedResults(job)
    .slice(0, outputs.length)
    .map((result, index) => ({
      index,
      format: outputs[index].format,
      fileName: resultFileName(job, index),
      bytes: result.bytes,
      resultUrl: `/api/jobs/${job.id}/results/${index}`,
    }));
}
