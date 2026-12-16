import { defineHandler } from "void";
import { db, sql } from "void/db";
import { outputsBucket, uploadsBucket } from "../../server/edge/buckets.ts";
import { metricsProblem } from "../../server/services/metrics/events.ts";

// GET /api/health: checks that D1 and both R2 buckets answer. Read-only.
export const GET = defineHandler(async (c) => {
  const checks: Record<string, string> = {};

  try {
    await db.run(sql`select 1`);
    checks.d1 = "ok";
  } catch (error) {
    checks.d1 = errorText(error);
  }

  for (const [name, open] of [
    ["uploads", () => uploadsBucket(c.env.UPLOADS)],
    ["outputs", () => outputsBucket(c.env.OUTPUTS)],
  ] as const) {
    try {
      await open().list({ limit: 1 });
      checks[name] = "ok";
    } catch (error) {
      checks[name] = errorText(error);
    }
  }

  const ok = checks.d1 === "ok" && checks.uploads === "ok" && checks.outputs === "ok";
  // Broken metrics do not make the service unhealthy, so they are reported beside `ok`.
  const metrics = metricsProblem(c.env);
  return c.json({ ok, checks, ...(metrics ? { metrics } : {}) }, ok ? 200 : 503);
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
