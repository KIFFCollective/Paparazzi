import { and, db, eq, lt, sql } from "void/db";
import { type Job, jobs } from "../../../db/schema.ts";
import { ApiError } from "../data/errors.ts";
import { finishJobOn, type StepResult, type StoredResult } from "../data/ownership.ts";
import { primarySql } from "../data/primary.ts";
import { retentionSeconds } from "../results/retention.ts";

// Job status changes after submit: the queue consumer's and the sweeper's (docs/SPEC.md 8).
// Every change is a conditional UPDATE that names the status it expects, and the caller
// checks whether a row actually changed. That is the whole concurrency story (TECH_STACK
// principle 5): a duplicate queue delivery finds no `queued` row to claim and stops.

/**
 * The job row for the queue consumer, which runs anyone's job. Routes and MCP tools
 * must not use this: they call getOwnedJob, so a foreign job looks missing (SPEC 9).
 * The name makes that boundary obvious — a caller that reaches for it should pause.
 */
export async function getJobForConsumer(id: string): Promise<Job> {
  const rows = await db.select().from(jobs).where(eq(jobs.id, id)).limit(1);
  if (!rows[0]) throw new ApiError("not_found", `No job with ID ${id}.`);
  return rows[0];
}

/** Moves a job from `queued` to `running`. Returns false if someone else got it first. */
export async function claimJob(id: string): Promise<boolean> {
  return changeStatus(id, "queued", { status: "running" });
}

/**
 * Moves a job from `running` back to `queued`, for example when no sandbox was free.
 * If the sandbox ran for a known window before being handed back, that time is added to
 * the row's running total so billing does not lose it (PR #7 review follow-up 4).
 */
export async function releaseJob(id: string, sandboxSeconds?: number): Promise<boolean> {
  if (sandboxSeconds && sandboxSeconds > 0) {
    const changed = await db
      .update(jobs)
      .set({
        status: "queued",
        sandboxSeconds: sql`coalesce(sandbox_seconds, 0) + ${sandboxSeconds}`,
        updatedAt: sql`(unixepoch())`,
      })
      .where(and(eq(jobs.id, id), eq(jobs.status, "running")))
      .returning({ id: jobs.id });
    return changed.length === 1;
  }
  return changeStatus(id, "running", { status: "queued" });
}

export async function finishJob(
  id: string,
  outcome:
    | {
        ok: true;
        results: StoredResult[];
        steps: StepResult[];
        /** How long the job's sandbox existed (services/jobs/sandbox.ts, SPEC 9). */
        sandboxSeconds: number;
        /** The job's notes, with any warnings from the conversion added. */
        notes?: string[];
      }
    | { ok: false; error: string; steps: StepResult[]; sandboxSeconds: number },
): Promise<boolean> {
  return finishJobOn(primarySql(), id, outcome);
}

// --- Stuck jobs (the sweeper, crons/sweep-stuck-jobs.ts) ---------------------------

/**
 * A job `running` for longer than this has lost its consumer: a queue consumer may run
 * for 15 minutes at most [CF], so the job will never be finished by it.
 */
export const RUNNING_TIMEOUT_S = 20 * 60;

/**
 * A job `queued` for longer than this has lost its queue message: the consumer gives up
 * retrying after about 30 minutes (queues/jobs.ts), or the send itself failed.
 */
export const QUEUED_TIMEOUT_S = 60 * 60;

const LOST_WHILE_RUNNING =
  "The job stopped without reporting a result: the converter crashed or ran past the " +
  "15-minute limit. Submit it again; if it fails again, try a lower quality or a smaller image.";
const LOST_WHILE_QUEUED =
  "No converter was free to run the job within an hour. Submit it again later.";

/** Marks stuck jobs `failed` and returns their IDs, split by the status they were in. */
export async function failStuckJobs(): Promise<{ running: string[]; queued: string[] }> {
  const running = await db
    .update(jobs)
    .set({
      status: "failed",
      error: LOST_WHILE_RUNNING,
      // The sandbox was alive from the claim (updated_at) to now — the most expensive
      // jobs, so we record the billed window rather than leave NULL (PR #7 review #4).
      // max(0, ...) guards against clock drift making updated_at slightly in the future.
      sandboxSeconds: sql`max(0, (unixepoch()) - updated_at)`,
      updatedAt: sql`(unixepoch())`,
    })
    .where(
      and(
        eq(jobs.status, "running"),
        // updated_at is set when the job is claimed, so this is the time since the claim.
        lt(jobs.updatedAt, sql`(unixepoch() - ${RUNNING_TIMEOUT_S})`),
      ),
    )
    .returning({ id: jobs.id });
  const queued = await db
    .update(jobs)
    .set({ status: "failed", error: LOST_WHILE_QUEUED, updatedAt: sql`(unixepoch())` })
    .where(
      and(
        eq(jobs.status, "queued"),
        // created_at, not updated_at: a job handed back for lack of a sandbox is
        // `queued` again with a fresh updated_at, but it has still waited since creation.
        lt(jobs.createdAt, sql`(unixepoch() - ${QUEUED_TIMEOUT_S})`),
      ),
    )
    .returning({ id: jobs.id });
  return { running: running.map((row) => row.id), queued: queued.map((row) => row.id) };
}

/**
 * Marks succeeded jobs whose result has passed its retention period `expired`, so status
 * and downloads say so instead of pointing at a file R2 has deleted (or soon will: R2
 * deletes within about a day of the rule's age). updated_at is the finish time.
 */
export async function expireOldResults(): Promise<string[]> {
  const expired = await db
    .update(jobs)
    .set({ status: "expired", updatedAt: sql`(unixepoch())` })
    .where(
      and(
        eq(jobs.status, "succeeded"),
        lt(jobs.updatedAt, sql`(unixepoch() - ${retentionSeconds("results")})`),
      ),
    )
    .returning({ id: jobs.id });
  return expired.map((row) => row.id);
}

async function changeStatus(
  id: string,
  from: Job["status"],
  values: Partial<typeof jobs.$inferInsert>,
): Promise<boolean> {
  const changed = await db
    .update(jobs)
    .set({ ...values, updatedAt: sql`(unixepoch())` })
    .where(and(eq(jobs.id, id), eq(jobs.status, from)))
    .returning({ id: jobs.id });
  return changed.length === 1;
}
