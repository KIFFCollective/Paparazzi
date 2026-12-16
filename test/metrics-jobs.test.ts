import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { insertJobUnderCap, type Sql } from "../server/services/data/ownership.ts";
import { memoryDrizzle, memorySql } from "./memory-sql.ts";

// Where the job lifecycle records metrics (server/services/jobs/run.ts and sweep.ts). The
// database is an in-memory SQLite and the sandbox run is a stand-in.

const state = vi.hoisted(() => ({
  sql: null as unknown as Sql,
  db: null as unknown as object,
  convert: null as unknown as () => Promise<object>,
}));

vi.mock("void/env", () => ({ env: {} }));
vi.mock("void/storage", () => ({ createStorage: (bucket: unknown) => bucket }));
vi.mock("void/sandbox", () => ({ getSandbox: async () => ({ destroy: async () => {} }) }));
vi.mock("void/db", async () => {
  const { and, eq, lt, sql } = await import("drizzle-orm");
  const db = new Proxy(
    {},
    { get: (_target, key) => (state.db as Record<PropertyKey, Function>)[key].bind(state.db) },
  );
  return { db, and, eq, lt, sql };
});
vi.mock("../server/services/data/primary.ts", () => ({ primarySql: () => state.sql }));
vi.mock("../server/edge/buckets.ts", () => ({ uploadsBucket: () => 0, outputsBucket: () => 0 }));
vi.mock("../server/services/jobs/sandbox.ts", () => ({
  convert: () => state.convert(),
  readSandboxSeconds: () => undefined,
}));

import { runJob } from "../server/services/jobs/run.ts";
import { sweepStuckJobs } from "../server/services/jobs/sweep.ts";

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
let points: Point[];
let env: Record<string, unknown>;

beforeEach(async () => {
  const sqlite = new DatabaseSync(":memory:");
  state.sql = memorySql(sqlite);
  state.db = memoryDrizzle(sqlite);
  points = [];
  const dataset = { writeDataPoint: (point: Point) => void points.push(point) };
  env = { KIFF_METRICS: "analytics-engine", METRICS: dataset, METRICS_OPS: dataset };
  await insertJobUnderCap(
    state.sql,
    {
      id: "job-1",
      owner: "alice",
      orgId: "org-1",
      inputs: "[]",
      source: JSON.stringify({ kind: "png" }),
      inputKey: "uploads/1/input",
      outputs: JSON.stringify([{ format: "bc7" }]),
      notes: "[]",
    },
    3,
  );
});

const named = (name: string) => points.filter((point) => point.indexes[0] === name);

describe("a job run by the queue consumer", () => {
  it("records its wait, its end and a cost refusal", async () => {
    state.convert = async () => ({
      result: { ok: false, error: "Too large", slowAt: "high", steps: [] },
      sandboxSeconds: 2,
    });

    await runJob({ jobId: "job-1", via: "http" }, env as never);

    expect(named("queue_wait").map((point) => point.blobs)).toEqual([["started"]]);
    expect(named("job_finished").map((point) => point.blobs)).toEqual([
      ["failed", "bc7", "png", "http", "0"],
    ]);
    expect(named("job_rejected_cost").map((point) => point.blobs)).toEqual([["high"]]);
    expect(JSON.stringify(points)).not.toMatch(/alice|org-1|job-1/);
  });
});

describe("a job the sweeper gives up on", () => {
  it("is recorded as failed, after waiting since it was submitted", async () => {
    await state.sql
      .prepare("UPDATE jobs SET created_at = unixepoch() - 7200 WHERE id = ?")
      .bind("job-1")
      .run();
    // Nothing to expire in this test; uploads and results keep their own tests.
    await sweepStuckJobs(env);

    expect(named("job_finished").map((point) => point.blobs)).toEqual([
      ["failed", "bc7", "png", "", "0"],
    ]);
    const [wait] = named("queue_wait");
    expect(wait.blobs).toEqual(["gave_up"]);
    expect(wait.doubles[0]).toBeGreaterThanOrEqual(7200);
  });
});
