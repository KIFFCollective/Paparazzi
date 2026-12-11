import {
  can,
  createKit,
  ErrorCode,
  type Kit,
  type Permission,
  type Principal,
} from "@kiffcollective/bouncer-kit";
import { parsePermission } from "@kiffcollective/bouncer-core";
import { verify } from "hono/jwt";
import { defineMiddleware } from "void";
import { env } from "void/env";
import { ApiError } from "./services/errors.ts";
import { errorResponse } from "./http.ts";

// One gate for every API route and MCP tool call (docs/research/auth-with-bouncer.md,
// sections 3, 5 and 7). Two modes behind one `requireCaller`:
//
// - Bouncer mode, on when BOUNCER_AUTH_URL and BOUNCER_APP_URL are both set: the
//   published `@kiffcollective/bouncer-kit` turns a session cookie, a `bnc_` API key
//   or an OAuth access token into one Principal. The owner of uploads and jobs
//   becomes principal.id, the only field Bouncer's contract lets apps key data on;
//   principal.orgId is stored beside it because Bouncer bills organizations (M3).
//   A bad, revoked or expired credential, and an unreachable auth server, never
//   reach the handler: the kit fails closed, and its result is mapped onto
//   Paparazzi's error shape below.
// - Token mode, on when both Bouncer URLs are unset (kept whole for self-hosting,
//   local development and CI; no KIFF service is contacted): the M1 gate, an HS256
//   JWT signed with JWT_SECRET and minted by scripts/mint-token.ts. The owner is
//   the token's `sub`, and every permission is granted.
//
// Exactly one of the two Bouncer URLs set is a half-switched deployment, never a
// working configuration: protected routes answer 503 auth_unavailable instead of
// falling back to token mode, so a missing value cannot quietly reopen the API to
// hand-minted JWT_SECRET tokens. Neither mode configured at all: 503 not_configured,
// as in M1.

declare module "void" {
  interface CloudContextVariables {
    /** The owner of uploads and jobs: `principal.id`, or `sub` in token mode. */
    caller: string;
    /** Which mode authenticated the caller; read by `callerCan`. */
    authMode: AuthMode;
    /** The caller's principal. Null in token mode, which has no principal. */
    principal: Principal | null;
    /** The organization behind the credential, when Bouncer names one. */
    orgId: string | null;
  }
}

/** The one gate's two configurations. Which one runs is decided by the env, not the caller. */
export type AuthMode = "bouncer" | "token";

/** What a caller is allowed to do, set by `requireCaller` and read by every handler. */
type Caller = {
  /** The mode that authenticated the caller. */
  mode: AuthMode;
  caller: string;
  principal: Principal | null;
  orgId: string | null;
};

/**
 * The one gate. `permission` names what the route needs, as `resource:action` — the
 * two Paparazzi permissions are `textures:read` (formats, own jobs and results) and
 * `textures:convert` (uploads and jobs); see `bouncer.permissions.json`. The MCP
 * route passes no permission because each of its tools checks its own, so a key that
 * can only read may still call the read tools.
 */
export function requireCaller(permission?: Permission) {
  return defineMiddleware(async (c, next) => {
    const config = bouncerConfig();
    const checked =
      config instanceof ApiError
        ? config
        : config.mode === "bouncer"
          ? await checkBouncer(config.kit, c.req.raw, permission)
          : await checkToken(c.req.header("authorization"));
    if (checked instanceof ApiError) {
      return errorResponse(checked);
    }
    c.set("caller", checked.caller);
    c.set("authMode", checked.mode);
    c.set("principal", checked.principal);
    c.set("orgId", checked.orgId);
    await next();
  });
}

/**
 * True when the caller may act with `permission`. `mode` must be the one that
 * authenticated the caller, not something inferred from the principal: token mode
 * grants everything (its M1 contract, and it has no principal); Bouncer mode asks the
 * principal's effective permissions, and a null principal is refused — in Bouncer mode
 * no principal means nobody was authenticated, never "grant". Both HTTP routes
 * (through `requireCaller`) and MCP tools (services/mcp.ts) decide through this one
 * function, so the two interfaces cannot drift.
 */
export function callerCan(
  mode: AuthMode,
  principal: Principal | null,
  permission: Permission,
): boolean {
  const parsed = parsePermission(permission);
  // A malformed name is a programming error (routes pass literals); refuse, never grant.
  if (parsed === null) return false;
  if (mode === "token") return true;
  if (principal === null) return false;
  return can(principal, parsed.resource, parsed.action);
}

/** The refusal a caller without `permission` gets, on either interface. */
export function missingPermission(permission: Permission): ApiError {
  return new ApiError("forbidden", `Your key or token does not allow ${permission}.`);
}

// --- Bouncer mode -------------------------------------------------------------------

/**
 * The app's one kit, created on first use because env values are only readable
 * inside a request. Reusing one instance shares jose's cached JWKS between
 * requests, so OAuth tokens keep verifying while the auth server is briefly down.
 * The cache is keyed by the config: env values do not change within an isolate, so
 * production holds exactly one kit.
 */
let kitCacheKey: string | null = null;
let kit: Kit | null = null;

function bouncerKit(config: { authUrl: string; audience: string }): Kit {
  const cacheKey = `${config.authUrl}|${config.audience}`;
  if (kit === null || kitCacheKey !== cacheKey) {
    kit = createKit({
      authUrl: config.authUrl,
      // The auth server's issuer is its origin (Bouncer's auth-options.ts).
      issuer: new URL(config.authUrl).origin,
      audience: config.audience,
    });
    kitCacheKey = cacheKey;
  }
  return kit;
}

/** Reads the Bouncer env values, or the ApiError that fail-closes every route. */
function bouncerConfig(): { mode: "bouncer"; kit: Kit } | { mode: "token" } | ApiError {
  const authUrl = env.BOUNCER_AUTH_URL;
  const audience = env.BOUNCER_APP_URL;
  if (!authUrl && !audience) return { mode: "token" };
  if (!authUrl || !audience) {
    // One without the other is a half-switched deployment. Answer 503 auth_unavailable
    // rather than running token mode: falling back would quietly reopen the API to
    // hand-minted JWT_SECRET tokens exactly when the operator believes Bouncer keys
    // are required. Both values are needed, and neither is a default for the other.
    const missing = authUrl ? "BOUNCER_APP_URL" : "BOUNCER_AUTH_URL";
    return new ApiError(
      "auth_unavailable",
      `Bouncer auth needs both BOUNCER_AUTH_URL and BOUNCER_APP_URL; ${missing} is not set.`,
    );
  }
  try {
    return { mode: "bouncer", kit: bouncerKit({ authUrl, audience }) };
  } catch (error) {
    // createKit checks its config and throws KitConfigError; env's url() validation
    // already rejects bad values at startup, so this only fires on a broken
    // deployment. Answer 503 rather than half-configuring auth.
    return new ApiError("not_configured", `Bouncer auth is not configured: ${errorText(error)}`);
  }
}

async function checkBouncer(
  authKit: Kit,
  request: Request,
  permission: Permission | undefined,
): Promise<Caller | ApiError> {
  const { principal, error } = await authKit.authenticate(request);
  if (principal === null) return authRefusal(error);
  if (permission !== undefined && !callerCan("bouncer", principal, permission)) {
    return missingPermission(permission);
  }
  return { mode: "bouncer", caller: principal.id, principal, orgId: principal.orgId };
}

/**
 * Maps the kit's answer onto Paparazzi's error shape (plan section 3). A null error
 * with no principal means the request carried no credential. `rate_limited` also
 * maps to 503: the credential is valid and the caller should retry, and Paparazzi
 * has no 429 code; the message says what happened. `origin_not_allowed` is the
 * kit's CSRF refusal of a cookie-authenticated write.
 */
function authRefusal(error: ErrorCode | null): ApiError {
  switch (error) {
    case ErrorCode.AuthUnavailable:
      return new ApiError(
        "auth_unavailable",
        "The sign-in service could not be reached. Try again later.",
      );
    case ErrorCode.RateLimited:
      return new ApiError(
        "auth_unavailable",
        "The sign-in service is limiting this credential. Try again later.",
      );
    case ErrorCode.OriginNotAllowed:
      return new ApiError(
        "forbidden",
        "A cookie-authenticated write must come from this app's own pages.",
      );
    default:
      return new ApiError(
        "unauthorized",
        "Send a valid API key or access token: Authorization: Bearer <credential>.",
      );
  }
}

// --- Token mode (self-hosting; DECISIONS 2026-11-06) --------------------------------

/** Returns the caller (`sub`) of a valid token, or the ApiError explaining the refusal. */
async function checkToken(header: string | undefined): Promise<Caller | ApiError> {
  const secret = env.JWT_SECRET;
  if (!secret) return new ApiError("not_configured", "API authentication is not configured.");

  const value = header ?? "";
  const token = value.startsWith("Bearer ") ? value.slice("Bearer ".length).trim() : "";
  if (!token) return new ApiError("unauthorized", "Send a token: Authorization: Bearer <token>.");

  let payload;
  try {
    // Checks the signature (Web Crypto, constant time), the algorithm, and `exp`/`nbf`
    // when present. Never log the token or the error's token field.
    payload = await verify(token, secret, "HS256");
  } catch {
    return new ApiError("unauthorized", "The token is invalid or has expired.");
  }

  // hono/jwt only checks `exp` if the token has one, so require it here.
  if (typeof payload.exp !== "number") {
    return new ApiError("unauthorized", "The token must have an expiry (exp).");
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    return new ApiError("unauthorized", "The token must name its caller (sub).");
  }
  // Token mode grants every permission (docs/research/auth-with-bouncer.md section 7).
  return { mode: "token", caller: payload.sub, principal: null, orgId: null };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
