import { getSandbox } from "void/sandbox";
import { type CpuInfo, type Probe, parseCpuInfo } from "./probe-checks.ts";

// M0 measurements that need a real Cloudflare container (roadmap v1, "Deployed").
// Each probe uses its own fresh sandbox and destroys it afterwards.
// Remove this file together with probe-checks.ts and routes/api/m0/probe.ts at the end of M0.

const MIB = 1024 * 1024;
const BIG_FILE_BYTES = 150 * MIB; // above the 100 MiB Worker-to-container body limit
const PROBE_TIMEOUT_MS = 5 * 60 * 1000;

export async function runProbe(probe: Probe): Promise<unknown> {
  switch (probe) {
    case "cpuinfo":
      return probeCpuInfo();
    case "coldstart":
      return probeColdStart();
    case "bigwrite":
      return probeBigWrite();
  }
}

async function probeCpuInfo(): Promise<CpuInfo> {
  return withSandbox("cpuinfo", async (sandbox, signal) => {
    const output = await sandbox.run(["cat", "/proc/cpuinfo"], { signal });
    return parseCpuInfo(new TextDecoder().decode(output.stdout));
  });
}

/** Time to the first command in a new sandbox (container start), then a second command. */
async function probeColdStart(): Promise<{ firstCommandMs: number; secondCommandMs: number }> {
  return withSandbox("coldstart", async (sandbox, signal) => {
    let started = Date.now();
    await sandbox.run(["true"], { signal });
    const firstCommandMs = Date.now() - started;
    started = Date.now();
    await sandbox.run(["true"], { signal });
    return { firstCommandMs, secondCommandMs: Date.now() - started };
  });
}

type BigWriteResult = {
  bytes: number;
  write: { ok: boolean; ms: number; sizeOnDisk?: number; error?: string };
  read?: { ok: boolean; ms: number; bytesRead?: number; error?: string };
};

/**
 * Streams a 150 MiB file into the sandbox with writeFile, then reads it back with readFile.
 * Answers SPEC 5.4: do file operations hit the 100 MiB body limit in either direction?
 */
async function probeBigWrite(): Promise<BigWriteResult> {
  return withSandbox("bigwrite", async (sandbox, signal) => {
    const result: BigWriteResult = { bytes: BIG_FILE_BYTES, write: { ok: false, ms: 0 } };

    let started = Date.now();
    try {
      await sandbox.files.writeFile("big.bin", zeroStream(BIG_FILE_BYTES), {
        cwd: "/workspace",
        signal,
      });
      const stat = await sandbox.run(["stat", "-c", "%s", "/workspace/big.bin"], { signal });
      const sizeOnDisk = Number(new TextDecoder().decode(stat.stdout).trim());
      result.write = { ok: sizeOnDisk === BIG_FILE_BYTES, ms: Date.now() - started, sizeOnDisk };
    } catch (error) {
      result.write = { ok: false, ms: Date.now() - started, error: errorText(error) };
      return result;
    }

    started = Date.now();
    try {
      const file = await sandbox.files.readFile("big.bin", { cwd: "/workspace", signal });
      const bytesRead = await countBytes(file.body);
      result.read = { ok: bytesRead === BIG_FILE_BYTES, ms: Date.now() - started, bytesRead };
    } catch (error) {
      result.read = { ok: false, ms: Date.now() - started, error: errorText(error) };
    }
    return result;
  });
}

type Sandbox = Awaited<ReturnType<typeof getSandbox>>;

/** Runs `work` in a fresh sandbox with no internet, and always destroys the sandbox. */
async function withSandbox<T>(
  name: string,
  work: (sandbox: Sandbox, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const sandbox = await getSandbox(`probe-${name}-${crypto.randomUUID()}`, {
    enableInternet: false,
  });
  try {
    return await work(sandbox, AbortSignal.timeout(PROBE_TIMEOUT_MS));
  } finally {
    await sandbox.destroy().catch(() => {});
  }
}

/** A stream of `total` zero bytes in 1 MiB chunks, so the Worker never holds the whole file. */
function zeroStream(total: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= total) {
        controller.close();
        return;
      }
      const size = Math.min(MIB, total - sent);
      controller.enqueue(new Uint8Array(size));
      sent += size;
    },
  });
}

async function countBytes(body: ReadableStream<Uint8Array> | null): Promise<number> {
  if (!body) {
    return 0;
  }
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
  }
  return total;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
