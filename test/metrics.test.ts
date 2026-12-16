import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createMetrics } from "@kiffcollective/metrics";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  metricsProblem,
  opsCatalog,
  productCatalog,
  recordCostRejection,
  recordJobFinished,
  recordQueueWait,
} from "../server/services/metrics/events.ts";
import { checkJobOutputs } from "../server/services/plan/cost.ts";
import { resolveOutputs } from "../server/services/plan/resolve.ts";

// Opt-in metrics (README "Metrics"): nothing is recorded or sent unless a deployer asks.

const job = {
  status: "succeeded" as const,
  source: JSON.stringify({ kind: "png" }),
  outputs: JSON.stringify([{ format: "bc7" }, { format: "astc_4x4" }]),
};

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

function dataset() {
  const points: Point[] = [];
  return { points, writeDataPoint: (point: Point) => void points.push(point) };
}

async function recordEverything(env: object): Promise<void> {
  await recordJobFinished(env, { ...job, via: "mcp", durationMs: 1200 });
  await recordCostRejection(env, "high");
  await recordQueueWait(env, "started", 7);
}

afterEach(() => vi.restoreAllMocks());

describe("off by default", () => {
  it.each([{}, { KIFF_METRICS: "off" }])("writes, logs and sends nothing (%o)", async (vars) => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const log = vi.spyOn(console, "log");
    const product = dataset();
    const ops = dataset();

    await recordEverything({ ...vars, METRICS: product, METRICS_OPS: ops });

    expect([...product.points, ...ops.points]).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(metricsProblem(vars)).toBeUndefined();
  });

  it("has no dataset binding in the committed config", () => {
    const config = readFileSync(
      fileURLToPath(new URL("../void.config.ts", import.meta.url)),
      "utf8",
    );
    expect(config).not.toMatch(/analytics_engine_datasets|KIFF_METRICS_ENDPOINT/);
  });
});

describe("turned on", () => {
  it("keeps product and ops events in their own datasets", async () => {
    const product = dataset();
    const ops = dataset();

    await recordEverything({
      KIFF_METRICS: "analytics-engine",
      METRICS: product,
      METRICS_OPS: ops,
    });

    // The column order here is what the queries in infra/analytics/ rely on.
    expect(product.points).toEqual([
      {
        indexes: ["job_finished"],
        blobs: ["succeeded", "bc7", "png", "mcp", "0"],
        doubles: [1200],
      },
      {
        indexes: ["job_finished"],
        blobs: ["succeeded", "astc_4x4", "png", "mcp", "1"],
        doubles: [1200],
      },
      { indexes: ["job_rejected_cost"], blobs: ["high"], doubles: [] },
    ]);
    expect(ops.points).toEqual([{ indexes: ["queue_wait"], blobs: ["started"], doubles: [7] }]);
  });

  it("says which binding is missing", () => {
    expect(metricsProblem({ KIFF_METRICS: "analytics-engine", METRICS: dataset() })).toBe(
      "ops events: METRICS_OPS binding missing",
    );
  });

  it("has catalogs that pass the package's rules", () => {
    for (const catalog of [productCatalog, opsCatalog]) {
      expect(() => createMetrics({}, catalog, { strict: true })).not.toThrow();
    }
  });
});

describe("cost refusals", () => {
  const source = { kind: "png", dynamicRange: "sdr", mayBeAnimated: false } as const;
  const check = (side: number) => {
    const { outputs } = resolveOutputs([{ format: "astc_4x4", quality: "high" }], source);
    return checkJobOutputs("png", [{ output: outputs[0], layers: 64 }], {
      width: side,
      height: side,
    });
  };

  it("name the quality that was too slow", () => {
    expect(check(4096)).toMatchObject({ ok: false, slowAt: "high" });
  });

  it("stay silent when the job fits", () => {
    expect(check(64)).toMatchObject({ ok: true });
  });
});
