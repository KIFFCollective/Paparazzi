// How long files are kept (docs/SPEC.md 6.1). Decided 2026-11-07: uploads 2 days,
// unfinished uploads 1 day, results 7 days.
//
// This file is the one place to change them. Two things read it:
// - the sweeper (sweep.ts), which marks uploads and jobs `expired` in D1, and
// - scripts/r2-lifecycle.ts, which writes the R2 lifecycle rule files in infra/r2/
//   that actually delete the bytes. Rerun it and apply the files after a change
//   (infra/r2/README.md); test/retention.test.ts fails while the files are out of date.
//
// Periods are whole days because R2 lifecycle rules work in days.

export const RETENTION_DAYS = {
  /** A completed upload's source file, counted from completion. */
  uploads: 2,
  /** An upload that was started but never completed (R2 aborts the multipart upload). */
  unfinishedUploads: 1,
  /** A succeeded job's result, counted from when the job finished. */
  results: 7,
} as const;

export const SECONDS_PER_DAY = 24 * 60 * 60;

export function retentionSeconds(kind: keyof typeof RETENTION_DAYS): number {
  return RETENTION_DAYS[kind] * SECONDS_PER_DAY;
}

/**
 * Where an output is stored. Everything is under `jobs/`, so the R2 lifecycle rule
 * deletes every output of a job together (retention.ts).
 */
export function resultKey(jobId: string, index: number, fileName: string): string {
  return index === 0 ? `jobs/${jobId}/${fileName}` : `jobs/${jobId}/${index}/${fileName}`;
}

/** Where a job's preview is stored: under `jobs/`, so it goes with the results. */
export function previewKey(jobId: string): string {
  return `jobs/${jobId}/preview.webp`;
}

/**
 * The second, in Unix time, at which a file's retention period ends. The sweeper marks rows
 * `expired` only every few minutes, so reads and links check this time as well.
 */
export function retainedUntil(kind: keyof typeof RETENTION_DAYS, since: number): number {
  return since + retentionSeconds(kind);
}

export function isPast(deadline: number, now: number = Date.now()): boolean {
  return deadline <= Math.floor(now / 1000);
}

// --- R2 lifecycle rules ------------------------------------------------------------

/** The body of Cloudflare's put-lifecycle API, as `wrangler r2 bucket lifecycle set` takes. */
export type LifecycleFile = { rules: LifecycleRule[] };

type AgeCondition = { condition: { type: "Age"; maxAge: number } };

type LifecycleRule = {
  id: string;
  enabled: true;
  conditions: { prefix: string };
  deleteObjectsTransition?: AgeCondition;
  abortMultipartUploadsTransition?: AgeCondition;
};

function age(seconds: number): AgeCondition {
  return { condition: { type: "Age", maxAge: seconds } };
}

/** The rule file for each bucket, keyed by bucket name. `maxAge` is in seconds. */
export function lifecycleFiles(): Record<string, LifecycleFile> {
  const { uploads, unfinishedUploads, results } = RETENTION_DAYS;
  return {
    "paparazzi-uploads": {
      rules: [
        {
          id: `delete-uploads-after-${uploads}-days`,
          enabled: true,
          conditions: { prefix: "uploads/" },
          deleteObjectsTransition: age(retentionSeconds("uploads")),
        },
        {
          id: `abort-incomplete-multipart-after-${unfinishedUploads}-day${unfinishedUploads === 1 ? "" : "s"}`,
          enabled: true,
          conditions: { prefix: "" },
          abortMultipartUploadsTransition: age(retentionSeconds("unfinishedUploads")),
        },
      ],
    },
    "paparazzi-outputs": {
      rules: [
        {
          id: `delete-outputs-after-${results}-days`,
          enabled: true,
          conditions: { prefix: "jobs/" },
          deleteObjectsTransition: age(retentionSeconds("results")),
        },
      ],
    },
  };
}
