import { UsageLimit } from "void/limits";
import { getSandbox } from "void/sandbox";
import type { createStorage } from "void/storage";
import type { StepResult } from "./jobs.ts";
import {
  type Preset,
  type Quality,
  type Step,
  inputFileName,
  outputFileName,
  parseFrameCount,
  planSteps,
  probeStep,
} from "./steps.ts";

// Runs one conversion in its own sandbox: copy the input in from R2, run the steps,
// copy the output back to R2, destroy the sandbox. See docs/SPEC.md section 5.

type Storage = ReturnType<typeof createStorage>;

const WORKDIR = "/workspace";
const MAX_FRAMES = 256; // proposal; the real cap is an open decision (SPEC 11)
const STDERR_LIMIT = 2000; // characters of stderr kept per step in D1

export type ConvertRequest = {
  jobId: string;
  preset: Preset;
  quality: Quality;
  inputKey: string;
  uploads: Storage;
  outputs: Storage;
  /** Whole-job deadline. The queue consumer passes a 13-minute budget (SPEC 8). */
  signal: AbortSignal;
};

export type ConvertResult =
  | {
      ok: true;
      outputKey: string;
      outputBytes: number;
      steps: StepResult[];
      transferMs: { in: number; out: number };
    }
  | { ok: false; error: string; steps: StepResult[] };

export class StepFailedError extends Error {
  constructor(
    readonly step: StepResult,
    message: string,
  ) {
    super(message);
    this.name = "StepFailedError";
  }
}

export async function convert(request: ConvertRequest): Promise<ConvertResult> {
  const { jobId, preset, quality, inputKey, uploads, outputs, signal } = request;
  const steps: StepResult[] = [];
  const sandbox = await getSandbox(`job-${jobId}`, {
    // The Worker moves every byte, so the sandbox needs no network (SPEC 5.1).
    enableInternet: false,
  });

  try {
    // 1. Input: stream the R2 object straight into the sandbox.
    const inStarted = Date.now();
    const source = await uploads.get(inputKey);
    if (!source) {
      return { ok: false, error: `Input ${inputKey} not found in the uploads bucket.`, steps };
    }
    await sandbox.files.writeFile(inputFileName(preset), source.body, { cwd: WORKDIR, signal });
    const inMs = Date.now() - inStarted;

    // 2. Probe, when the steps depend on the input (animated frame count).
    const probe = probeStep(preset);
    let frameCount: number | undefined;
    if (probe) {
      const stdout = await runStep(sandbox, probe, steps, signal);
      frameCount = parseFrameCount(stdout, MAX_FRAMES);
    }

    // 3. The conversion steps, in order. Any non-zero exit stops the job.
    for (const step of planSteps(preset, quality, { frameCount })) {
      await runStep(sandbox, step, steps, signal);
    }

    // 4. Output: read the file back and store it.
    // M0 buffers the output in Worker memory, because R2 `put` needs a known length and
    // outputs are far below the 128 MB isolate limit. Streaming with a known length is
    // an M1 item (SPEC 5.4).
    const outStarted = Date.now();
    const file = await sandbox.files.readFile(outputFileName(preset), { cwd: WORKDIR, signal });
    const bytes = await file.arrayBuffer();
    const outputKey = `jobs/${jobId}/${outputFileName(preset)}`;
    await outputs.put(outputKey, bytes, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    const outMs = Date.now() - outStarted;

    return {
      ok: true,
      outputKey,
      outputBytes: bytes.byteLength,
      steps,
      transferMs: { in: inMs, out: outMs },
    };
  } catch (error) {
    // No sandbox capacity is not a failed conversion: let the caller retry the job.
    if (error instanceof UsageLimit) {
      throw error;
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error), steps };
  } finally {
    // Memory is billed while the sandbox exists, so never leave one behind.
    await sandbox.destroy().catch(() => {});
  }
}

type Sandbox = Awaited<ReturnType<typeof getSandbox>>;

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
