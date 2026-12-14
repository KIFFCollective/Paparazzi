// Short-lived signed links (docs/SPEC.md 7.2). An MCP client signed in with OAuth keeps
// its token to itself, so its shell cannot send an Authorization header. The MCP tools
// hand it URLs that carry their own proof instead: an HMAC over the one operation, the
// one row, that row's owner and the expiry time. Nothing is stored, and a link cannot be
// changed to reach another row, another operation or a later time.
//
// The signature is a bearer credential until it expires: never log it, and never log a
// URL that carries it.

/** How long a link works. The client calls the tool again for a fresh one. */
export const LINK_TTL_SECONDS = 15 * 60;

/** Shorter secrets count as not configured, so a typo cannot weaken every link. */
const MIN_SECRET_LENGTH = 32;

/** The only two things a link can do. */
export type LinkOperation = "put-parts" | "get-result";

export type SignedQuery = {
  /** `expires=…&signature=…`, ready to put after the `?`. */
  query: string;
  /** The expiry as an ISO 8601 time, for the caller to read. */
  expiresAt: string;
};

/**
 * What a download link is signed over: the job ID for `/result`, the job ID and output
 * number for `/results/:n`.
 */
export function resultLinkId(jobId: string, index?: string | number): string {
  return index === undefined ? jobId : `${jobId}/results/${index}`;
}

/** The signing secret, or undefined when signed links are off. */
export function usableLinkSecret(value: string | undefined): string | undefined {
  return value !== undefined && value.length >= MIN_SECRET_LENGTH ? value : undefined;
}

/**
 * Signs one operation on one row. The caller must already have checked that `owner` owns
 * the row and may do the operation: a link grants exactly what was checked then.
 * `notAfter` (Unix seconds) is when the file behind the link goes, so no link outlives it.
 */
export async function signLink(
  secret: string,
  operation: LinkOperation,
  rowId: string,
  owner: string,
  now: number = Date.now(),
  notAfter: number = Infinity,
): Promise<SignedQuery> {
  const expires = Math.min(Math.floor(now / 1000) + LINK_TTL_SECONDS, notAfter);
  const key = await hmacKey(secret, "sign");
  const mac = await crypto.subtle.sign("HMAC", key, message(operation, rowId, owner, expires));
  // Hex on purpose: Cloudflare documents that Tail Workers see long hex runs in URLs as
  // REDACTED. It does not say the same for `wrangler tail` or stored logs, so do not
  // rely on it there (docs/SPEC.md 7.2).
  const signature = Array.from(new Uint8Array(mac), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    query: `expires=${expires}&signature=${signature}`,
    expiresAt: new Date(expires * 1000).toISOString(),
  };
}

/** True when the signature matches this operation, row and owner and has not expired. */
export async function verifyLink(
  secret: string,
  operation: LinkOperation,
  rowId: string,
  owner: string,
  expires: string | undefined,
  signature: string | undefined,
  now: number = Date.now(),
): Promise<boolean> {
  if (!expires || !/^\d{1,12}$/.test(expires)) return false;
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Number(expires) <= Math.floor(now / 1000)) return false;
  const bytes = Uint8Array.from(signature.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  const key = await hmacKey(secret, "verify");
  // crypto.subtle.verify compares in constant time; never compare signature strings.
  return crypto.subtle.verify(
    "HMAC",
    key,
    bytes,
    message(operation, rowId, owner, Number(expires)),
  );
}

function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

/** A JSON array keeps the fields apart whatever characters an owner ID holds. */
function message(operation: LinkOperation, rowId: string, owner: string, expires: number) {
  return new TextEncoder().encode(
    JSON.stringify(["paparazzi-link-v1", operation, rowId, owner, expires]),
  );
}
