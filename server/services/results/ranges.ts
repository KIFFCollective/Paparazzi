// Range header parsing for result downloads (docs/SPEC.md 7.1). Pure, unit tested.

/** A byte range to send, or "unsatisfiable" for a range outside the file. */
export type ByteRange = { offset: number; length: number } | "unsatisfiable";

/**
 * Parses a `Range` header for one range (`bytes=0-99`, `bytes=100-`, `bytes=-500`).
 * Returns undefined when the whole file should be sent: no header, a unit other than
 * bytes, or several ranges (allowed by RFC 9110, which lets servers ignore Range).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | undefined {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return undefined;
  const [, startText, endText] = match;
  if (startText === "" && endText === "") return undefined;

  if (startText === "") {
    // Suffix range: the last N bytes.
    const suffix = Number(endText);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }

  const start = Number(startText);
  if (start >= size) return "unsatisfiable";
  const end = endText === "" ? size - 1 : Math.min(Number(endText), size - 1);
  if (end < start) return undefined;
  return { offset: start, length: end - start + 1 };
}
