// Pure helpers for the M0 probes (no Void runtime imports, so unit tests can load them).
// Kept as a regression check; see routes/api/m0/probe.ts for when to remove it.

export const PROBES = ["cpuinfo", "coldstart", "bigwrite"] as const;
export type Probe = (typeof PROBES)[number];

export function isProbe(value: string): value is Probe {
  return (PROBES as readonly string[]).includes(value);
}

/** Compares two strings in constant time, so the response time does not leak the token. */
export function tokensMatch(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  // Compare against `b` even when lengths differ, so the work does not depend on `given`.
  let difference = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) {
    difference |= (a[i] ?? 0) ^ b[i]!;
  }
  return difference === 0;
}

export type CpuInfo = {
  model: string;
  cores: number;
  sse41: boolean;
  avx2: boolean;
};

/** Reads model name, core count and the two SIMD flags basisu cares about. */
export function parseCpuInfo(text: string): CpuInfo {
  const lines = text.split("\n");
  const valueOf = (line: string) => line.slice(line.indexOf(":") + 1).trim();
  const model = lines.find((line) => line.startsWith("model name"));
  const flags = lines.find((line) => line.startsWith("flags"));
  const flagSet = new Set(flags ? valueOf(flags).split(/\s+/) : []);
  return {
    model: model ? valueOf(model) : "unknown",
    cores: lines.filter((line) => line.startsWith("processor")).length,
    sse41: flagSet.has("sse4_1"),
    avx2: flagSet.has("avx2"),
  };
}
