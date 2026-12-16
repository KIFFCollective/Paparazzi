import { UsageLimit } from "void/limits";
import { getSandbox } from "void/sandbox";
import type { createStorage } from "void/storage";
import { type ScanCache, losesAlpha, outputSteps, planScans } from "../plan/alpha.ts";
import { MAX_SCAN_PIXELS } from "../plan/limits.ts";
import { ENCODE_TIME_LIMIT_MS } from "../plan/limits.ts";
import { checkJobOutputs, previewCostMs, resultSizeProblem } from "../plan/cost.ts";
import { findFormat } from "../plan/formats.ts";
import { sandboxIdFor } from "../data/ids.ts";
import type { StepResult, StoredResult } from "../data/ownership.ts";
import type { ResolvedOutput, SourceInfo } from "../plan/resolve.ts";
import type { Quality } from "../plan/schema.ts";
import {
  PREVIEW_FILE,
  PREVIEW_TIMEOUT_MS,
  needsWrittenSize,
  previewAttempts,
} from "../plan/preview-plan.ts";
import { previewKey, resultKey } from "../results/retention.ts";
import {
  type PlanInfo,
  type PlanJob,
  frameProbeStep,
  inputFileName,
  layersToEncode,
  measureOutputStep,
  measureStep,
  outputFileName,
  parseFrameCount,
  parseImageSize,
} from "../plan/routing.ts";
import { type Step } from "../plan/types.ts";
import {
  WARNING_PREFIX,
  blockSizeWarning,
  isBcFormat,
  lostAlphaWarning,
  noPreviewWarning,
  qualityWarning,
  signedHdrWarning,
  uncheckedAlphaWarning,
} from "../plan/warnings.ts";

// Runs one job in its own sandbox: copy the input in from R2, then for each output run
// its steps and copy the file back to R2, then destroy the sandbox. See docs/SPEC.md 5.

type Storage = ReturnType<typeof createStorage>;

const WORKDIR = "/workspace";
const STDERR_LIMIT = 2000; // characters of stderr kept per step in D1

export type ConvertRequest = {
  jobId: string;
  plan: { source: SourceInfo; outputs: ResolvedOutput[] };
  inputKey: string;
  uploads: Storage;
  outputs: Storage;
  /** Whole-job deadline. The queue consumer passes a 13-minute budget (SPEC 8). */
  signal: AbortSignal;
};

export type ConvertResult =
  | {
      ok: true;
      /** One per output, in the job's order. */
      results: StoredResult[];
      steps: StepResult[];
      /** Notes the caller should act on (services/plan/warnings.ts). */
      warnings: string[];
      transferMs: { in: number; out: number };
    }
  | {
      ok: false;
      error: string;
      steps: StepResult[];
      /** Set when the cost check refused the job: the quality that was too slow. */
      slowAt?: Quality;
    };

/** What convert() reports about one job: its result and the sandbox's lifetime. */
export type ConvertOutcome = {
  result: ConvertResult;
  /**
   * Seconds the sandbox existed: from the first file operation to the destroy() in the
   * finally block. Memory and disk are billed for exactly that window (SPEC 5.3, 12),
   * so the job records it (SPEC 9). Zero when the sandbox never started.
   */
  sandboxSeconds: number;
};

export class StepFailedError extends Error {
  constructor(
    readonly step: StepResult,
    message: string,
  ) {
    super(message);
    this.name = "StepFailedError";
  }
}

export async function convert(request: ConvertRequest): Promise<ConvertOutcome> {
  const { jobId } = request;
  const steps: StepResult[] = [];
  const sandbox = await getSandbox(sandboxIdFor(jobId), {
    // The Worker moves every byte, so the sandbox needs no network (SPEC 5.1).
    enableInternet: false,
  });

  let outcome: StepsOutcome | undefined;
  try {
    outcome = await runSteps(request, sandbox, steps);
  } finally {
    // Memory is billed while the sandbox exists, so never leave one behind.
    await sandbox.destroy().catch(() => {});
  }

  // Only the no-sandbox-capacity error leaves no outcome, and it is rethrown inside
  // runSteps, so this line is not reached without one.
  if (!outcome) throw new Error("The conversion ended without a result.");
  return {
    result: outcome.result,
    // The window from the first file operation to the finished destroy() above is what
    // memory and disk are billed for (SPEC 5.3), so it is what the job records (SPEC 9).
    // Zero when the sandbox never started (the input was missing from R2).
    sandboxSeconds:
      outcome.sandboxStartedAt === 0 ? 0 : (Date.now() - outcome.sandboxStartedAt) / 1000,
  };
}

/** What runSteps reports: its result, and when the sandbox came to life. */
type StepsOutcome = {
  result: ConvertResult;
  /** Date.now() just before the first file operation, which is what starts the sandbox.
   *  Zero when no file operation ever ran. */
  sandboxStartedAt: number;
};

/** The steps of one conversion, inside a sandbox that is already created. */
async function runSteps(
  request: ConvertRequest,
  sandbox: Sandbox,
  steps: StepResult[],
): Promise<StepsOutcome> {
  const { jobId, plan, inputKey, uploads, outputs, signal } = request;

  // What the job is doing, for the timeout message.
  let stage = "copying the input into the sandbox";
  // getSandbox() starts nothing: the first file operation starts the sandbox, and that
  // is where its billed lifetime begins (SPEC 5.3).
  let sandboxStartedAt = 0;

  try {
    // 1. Input: stream the R2 object straight into the sandbox.
    const source = await uploads.get(inputKey);
    if (!source) {
      return {
        result: { ok: false, error: `Input ${inputKey} not found in the uploads bucket.`, steps },
        sandboxStartedAt,
      };
    }
    sandboxStartedAt = Date.now();
    const inStarted = sandboxStartedAt;
    await sandbox.files.writeFile(inputFileName(plan.source.kind), source.body, {
      cwd: WORKDIR,
      signal,
    });
    const inMs = Date.now() - inStarted;

    // 2. Measure: frame count (GIF, WebP) and dimensions decide the plan and its cost.
    stage = "reading the input's size";
    const probe = frameProbeStep(plan);
    let frameCount: number | undefined;
    if (probe) {
      frameCount = parseFrameCount(await runStep(sandbox, probe, steps, signal));
    }
    const measured = parseImageSize(
      await runStep(sandbox, measureStep(plan.source.kind), steps, signal),
    );
    // The encoder sees the prepared image, so the limits and the cost use its size. A job
    // that resizes also decodes the whole source, so that is limited and costed too, before
    // any decoding starts: a small file can hold a huge image.
    const jobs: PlanJob[] = plan.outputs.map((output) => ({ source: plan.source, output }));
    const items = jobs.map((job) => ({
      output: job.output,
      layers: layersToEncode(job, measured.layers, frameCount),
    }));
    const cost = checkJobOutputs(plan.source.kind, items, measured);
    if (!cost.ok) {
      return {
        result: { ok: false, error: cost.message, slowAt: cost.slowAt, steps },
        sandboxStartedAt,
      };
    }

    // 3. One output at a time: its steps in order, then its file out to R2 before the next
    // output can reuse the same names. Any non-zero exit stops the job.
    //
    // Output 0 goes last. The preview shows it and reads its files, so the preview is then
    // the last work of the job and takes no time from any output.
    const order = [...jobs.keys()].slice(1).concat(0);
    const ordered = order.map((index) => jobs[index]);
    const plannedScans = planScans(plan.source.kind, items, measured);
    const results: StoredResult[] = [];
    const warningsByOutput: string[][] = jobs.map(() => []);
    let outMs = 0;
    let totalBytes = 0;
    const scans: ScanCache = new Map();
    for (const [position, index] of order.entries()) {
      const job = jobs[index];
      const warnings = warningsByOutput[index];
      const info = { frameCount, size: measured };
      const commands = outputSteps(ordered, position, info, scans, plannedScans);
      let next = commands.next();
      while (!next.done) {
        stage = `running ${next.value.tool}`;
        next = commands.next(await runStep(sandbox, next.value, steps, signal));
      }
      const { hasTransparency, unchecked } = next.value;
      const outputWarnings: string[] = [];
      if (unchecked) outputWarnings.push(uncheckedAlphaWarning(MAX_SCAN_PIXELS));
      if (hasTransparency && losesAlpha(job.output)) {
        const format = findFormat(job.output.format);
        outputWarnings.push(lostAlphaWarning(job.output.format, format?.range ?? "sdr"));
      }
      const { format, quality } = job.output;
      for (const warning of [
        qualityWarning(format, quality, findFormat(format)?.range ?? "sdr"),
        signedHdrWarning(format),
      ]) {
        if (warning) outputWarnings.push(warning);
      }
      for (const warning of outputWarnings) {
        warnings.push(jobs.length > 1 ? labelWarning(warning, index) : warning);
      }

      // Block compressed outputs of an odd size are legal but not usable everywhere.
      if (isBcFormat(job.output.format)) {
        stage = "reading the result's size";
        const written = parseImageSize(
          await runStep(sandbox, measureOutputStep(job.output), steps, signal),
        );
        const warning = blockSizeWarning(job.output.format, written);
        if (warning) warnings.push(jobs.length > 1 ? labelWarning(warning, index) : warning);
      }

      // Stream the file from the sandbox into R2. R2 needs to know the length of a
      // stream up front, so read the size first and pass the bytes through a
      // FixedLengthStream, which also fails the copy if the byte count comes out different.
      stage = "copying the result out of the sandbox";
      const outStarted = Date.now();
      const outputName = outputFileName(job.output);
      const bytes = Number((await sandbox.files.stat(outputName, { cwd: WORKDIR, signal })).size);
      // The real sizes, checked before each copy: the estimate above is only an estimate.
      totalBytes += bytes;
      const sizeProblem = resultSizeProblem(totalBytes);
      if (sizeProblem) {
        return { result: { ok: false, error: sizeProblem, steps }, sandboxStartedAt };
      }
      const file = await sandbox.files.readFile(outputName, { cwd: WORKDIR, signal });
      if (!file.body) throw new Error("The sandbox returned the result without a body.");
      const key = resultKey(jobId, index, outputName);
      await outputs.put(key, file.body.pipeThrough(new FixedLengthStream(bytes)), {
        httpMetadata: { contentType: "application/octet-stream" },
      });
      outMs += Date.now() - outStarted;
      results[index] = { key, bytes };
    }

    // 4. The preview of output 0, whose files are still there. It is skipped when the job
    // has already run so long that there is no comfortable room left for it. Running out of
    // time during it does not fail the job: every result is stored by now.
    stage = "making the preview";
    const warnings = warningsByOutput.flat();
    const elapsedMs = Date.now() - sandboxStartedAt;
    if (
      elapsedMs + previewCostMs(jobs[0].output, measured, items[0].layers) >
      ENCODE_TIME_LIMIT_MS
    ) {
      warnings.push(noPreviewWarning("no time"));
    } else if (!(await makePreview(request, sandbox, jobs[0], { frameCount, size: measured }))) {
      warnings.push(noPreviewWarning("failed"));
    }

    return {
      result: { ok: true, results, steps, warnings, transferMs: { in: inMs, out: outMs } },
      sandboxStartedAt,
    };
  } catch (error) {
    // No sandbox capacity is not a failed conversion: let the caller retry the job.
    if (error instanceof UsageLimit) {
      // If the sandbox was alive before the limit was hit, attach the elapsed window
      // so the caller can record it on the row (PR #7 review follow-up 4).
      const elapsed = sandboxStartedAt > 0 ? (Date.now() - sandboxStartedAt) / 1000 : 0;
      if (elapsed > 0) attachSandboxSeconds(error, elapsed);
      throw error;
    }
    if (signal.aborted) {
      return {
        result: { ok: false, error: `The job ran out of time while ${stage}.`, steps },
        sandboxStartedAt,
      };
    }
    return {
      result: { ok: false, error: error instanceof Error ? error.message : String(error), steps },
      sandboxStartedAt,
    };
  }
}

/**
 * Writes a small WebP of the job's first output next to its results, and says whether it
 * did. A preview is a convenience, so no failure here fails the job: it is logged, and the
 * caller warns. Its commands are left out of the job's steps for the same reason.
 */
async function makePreview(
  request: ConvertRequest,
  sandbox: Sandbox,
  job: PlanJob,
  info: PlanInfo,
): Promise<boolean> {
  const failed = (what: string, error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`Preview of job ${request.jobId} ${what} failed: ${reason}`);
  };
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(PREVIEW_TIMEOUT_MS)]);
  const run = (step: Step) => runStep(sandbox, step, [], signal);
  try {
    const written = needsWrittenSize(job.output)
      ? parseImageSize(await run(measureOutputStep(job.output)))
      : undefined;
    for (const attempt of previewAttempts(job, info, written)) {
      try {
        for (const step of attempt.steps) await run(step);
        const { size } = await sandbox.files.stat(PREVIEW_FILE, { cwd: WORKDIR, signal });
        const file = await sandbox.files.readFile(PREVIEW_FILE, { cwd: WORKDIR, signal });
        if (!file.body) throw new Error("The sandbox returned the preview without a body.");
        await request.outputs.put(
          previewKey(request.jobId),
          file.body.pipeThrough(new FixedLengthStream(Number(size))),
          {
            httpMetadata: { contentType: "image/webp" },
            customMetadata: { of: attempt.of },
          },
        );
        return true;
      } catch (error) {
        // Try the next way of making it, if there is one.
        failed(`from the ${attempt.of}`, error);
      }
    }
  } catch (error) {
    failed("(reading the result's size)", error);
  }
  return false;
}

/** Says which output a warning is about, keeping the prefix the job view looks for. */
function labelWarning(warning: string, index: number): string {
  return `${WARNING_PREFIX}output ${index}: ${warning.slice(WARNING_PREFIX.length)}`;
}

type Sandbox = Awaited<ReturnType<typeof getSandbox>>;

/**
 * Attaches the known sandbox lifetime to a UsageLimit so the caller can record it on
 * the job row. Kept as a non-enumerable property to avoid leaking into JSON output.
 */
const SANDBOX_SECONDS = Symbol("sandboxSeconds");

function attachSandboxSeconds(error: Error, seconds: number): void {
  Object.defineProperty(error, SANDBOX_SECONDS, { value: seconds, enumerable: false });
}

/** Reads the sandbox seconds that `attachSandboxSeconds` stored, or undefined if none. */
export function readSandboxSeconds(error: unknown): number | undefined {
  if (error && typeof error === "object" && SANDBOX_SECONDS in error) {
    const value = (error as Record<symbol, unknown>)[SANDBOX_SECONDS];
    return typeof value === "number" ? value : undefined;
  }
  return undefined;
}

/** Runs one command, records its result, and returns stdout. Throws on a non-zero exit. */
async function runStep(
  sandbox: Sandbox,
  step: Step,
  results: StepResult[],
  signal: AbortSignal,
): Promise<string> {
  const started = Date.now();
  const output = await sandbox.run([step.tool, ...step.args], { cwd: WORKDIR, signal });
  const decoder = new TextDecoder();
  const stderr = decoder.decode(output.stderr).slice(-STDERR_LIMIT);
  const result: StepResult = {
    tool: step.tool,
    exitCode: output.exitCode,
    ms: Date.now() - started,
    stderr,
  };
  results.push(result);
  if (output.exitCode !== 0) {
    throw new StepFailedError(
      result,
      `${step.tool} exited with code ${output.exitCode}: ${stderr.trim()}`,
    );
  }
  return decoder.decode(output.stdout);
}
