import { and, db, eq, sql } from "void/db";
import { type Job, jobs } from "../../db/schema.ts";
import type { Preset } from "./steps.ts";

// Job rows and their status changes. Every change is a conditional UPDATE that names
// the status it expects, and the caller checks whether a row actually changed. That
// is the whole concurrency story (TECH_STACK principle 5): a duplicate queue delivery
// finds no `queued` row to claim and stops.

export async function createJob(id: string, preset: Preset, inputKey: string): Promise<void> {
  await db.insert(jobs).values({ id, status: "queued", preset, inputKey });
}

/** Moves a job from `queued` to `running`. Returns false if someone else got it first. */
export async function claimJob(id: string): Promise<boolean> {
  const changed = await db
    .update(jobs)
    .set({ status: "running", updatedAt: sql`(unixepoch())` })
    .where(and(eq(jobs.id, id), eq(jobs.status, "queued")))
    .returning({ id: jobs.id });
  return changed.length === 1;
}

/** Moves a job from `running` back to `queued`, for example when no sandbox was free. */
export async function releaseJob(id: string): Promise<boolean> {
  const changed = await db
    .update(jobs)
    .set({ status: "queued", updatedAt: sql`(unixepoch())` })
    .where(and(eq(jobs.id, id), eq(jobs.status, "running")))
    .returning({ id: jobs.id });
  return changed.length === 1;
}

export type StepResult = {
  tool: string;
  exitCode: number;
  ms: number;
  stderr: string;
};

export async function finishJob(
  id: string,
  outcome:
    | { ok: true; outputKey: string; steps: StepResult[] }
    | { ok: false; error: string; steps: StepResult[] },
): Promise<boolean> {
  const values = outcome.ok
    ? {
        status: "succeeded" as const,
        outputKey: outcome.outputKey,
        steps: JSON.stringify(outcome.steps),
      }
    : { status: "failed" as const, error: outcome.error, steps: JSON.stringify(outcome.steps) };
  const changed = await db
    .update(jobs)
    .set({ ...values, updatedAt: sql`(unixepoch())` })
    .where(and(eq(jobs.id, id), eq(jobs.status, "running")))
    .returning({ id: jobs.id });
  return changed.length === 1;
}

export async function getJob(id: string): Promise<Job | undefined> {
  const rows = await db.select().from(jobs).where(eq(jobs.id, id)).limit(1);
  return rows[0];
}
