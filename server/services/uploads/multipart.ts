// Part arithmetic for multipart uploads (docs/SPEC.md 7.1). Pure, unit tested.

/** 64 MiB: under the 100 MB request body limit, above R2's 5 MiB minimum part size. */
export const PART_SIZE = 64 * 1024 * 1024;

export function partCountFor(size: number, partSize: number = PART_SIZE): number {
  return Math.ceil(size / partSize);
}

/** Bytes part `n` (1-based) must carry: R2 needs every part but the last to be equal. */
export function expectedPartLength(size: number, partSize: number, n: number): number {
  const partCount = partCountFor(size, partSize);
  return n < partCount ? partSize : size - partSize * (partCount - 1);
}
