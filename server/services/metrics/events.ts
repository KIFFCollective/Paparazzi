import { createMetrics, defineCatalog, type MetricsSink } from "@kiffcollective/metrics";

// Opt-in metrics (README "Metrics"). With no KIFF_METRICS nothing is recorded and nothing
// is sent. Never add an organization, user, key, upload or job ID to these events, nor
// anything a caller typed.
//
// Two datasets keep product and operational numbers apart. Sandbox seconds are not here:
// they are a billing figure and stay on the job row (docs/SPEC.md 12).
//
// The queries in infra/analytics/ read props by position, so only ever append to a list.

export const productCatalog = defineCatalog({
  // One data point per requested output. `output` is its index, so `output = '0'`
  // counts jobs.
  job_finished: {
    props: ["status", "format", "source_kind", "via", "output"],
    value: "duration_ms",
  },
  job_rejected_cost: { props: ["quality"] },
});

export const opsCatalog = defineCatalog({
  queue_wait: { props: ["result"], value: "seconds" },
});

/** How the job was submitted. */
export type Via = "http" | "mcp";

/** The Worker's env: KIFF_METRICS and the two optional Analytics Engine bindings. */
type MetricsEnv = { KIFF_METRICS?: unknown; METRICS?: unknown; METRICS_OPS?: unknown };

function productSink(env: object): MetricsSink {
  return createMetrics(env, productCatalog);
}

function opsSink(env: object): MetricsSink {
  const { KIFF_METRICS, METRICS_OPS } = env as MetricsEnv;
  // The package always reads the binding named METRICS, so hand it the ops one.
  return createMetrics({ KIFF_METRICS, METRICS: METRICS_OPS }, opsCatalog);
}

/** Why metrics that were asked for are not recorded, for the health route. */
export function metricsProblem(env: object): string | undefined {
  const problems: string[] = [];
  const product = productSink(env).problem;
  if (product) problems.push(`product events: ${product}`);
  // The package calls every binding METRICS; name the one the deployer has to add.
  const ops = opsSink(env).problem?.replace("METRICS binding", "METRICS_OPS binding");
  if (ops) problems.push(`ops events: ${ops}`);
  return problems.length > 0 ? problems.join("; ") : undefined;
}

export async function recordJobFinished(
  env: object,
  job: {
    status: "succeeded" | "failed";
    /** The job row's `source` and `outputs` columns (JSON). */
    source: string;
    outputs: string;
    /** Unknown for a job the sweeper failed: the row does not store it. */
    via?: Via;
    /** How long the run that finished it took. Unknown for a job the sweeper failed. */
    durationMs?: number;
  },
): Promise<void> {
  const sink = productSink(env);
  if (!sink.enabled) return;
  const { kind } = JSON.parse(job.source) as { kind: string };
  const outputs = JSON.parse(job.outputs) as { format: string }[];
  for (const [index, { format }] of outputs.entries()) {
    sink.record({
      name: "job_finished",
      props: {
        status: job.status,
        format,
        source_kind: kind,
        ...(job.via ? { via: job.via } : {}),
        output: index,
      },
      value: job.durationMs,
    });
  }
  await sink.flush();
}

export async function recordCostRejection(env: object, quality: string): Promise<void> {
  const sink = productSink(env);
  sink.record({ name: "job_rejected_cost", props: { quality } });
  await sink.flush();
}

/**
 * How long a job waited from submit until it got a sandbox (`started`), or until the
 * sweeper stopped waiting for one (`gave_up`).
 */
export async function recordQueueWait(
  env: object,
  result: "started" | "gave_up",
  seconds: number,
): Promise<void> {
  const sink = opsSink(env);
  // Clocks differ a little between the database and the Worker.
  sink.record({ name: "queue_wait", props: { result }, value: Math.max(0, seconds) });
  await sink.flush();
}
