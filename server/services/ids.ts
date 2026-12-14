import { v7 } from "uuid";

// Upload and job IDs are UUID v7 (TECH_STACK): time-ordered, so new rows sort after old
// ones and IDs say roughly when they were made. From the `uuid` package (DECISIONS
// 2026-11-06).

export function newId(): string {
  return v7();
}

/** One sandbox per job, named after it, so the sweeper can find and destroy it. */
export function sandboxIdFor(jobId: string): string {
  return `job-${jobId}`;
}
