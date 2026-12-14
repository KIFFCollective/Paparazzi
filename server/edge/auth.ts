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
import { ALL_PERMISSIONS } from "./permissions.ts";
import { ApiError } from "../services/data/errors.ts";
import { errorResponse } from "./http.ts";
import {
  type LinkOperation,
  usableLinkSecret,
  resultLinkId,
  verifyLink,
} from "../services/results/links.ts";
import { type Caller, ownerOfRow } from "../services/data/ownership.ts";
import { primarySql } from "../services/data/primary.ts";

// One gate for every API route and MCP tool call (docs/research/auth-with-bouncer.md,
// sections 3, 5 and 7). Two modes behind one `requireCaller`:
//
// - Bouncer mode, on when BOUNCER_AUTH_URL and BOUNCER_APP_URL are both set: the
//   published `@kiffcollective/bouncer-kit` turns a session cookie, a `bnc_` API key
//   or an OAuth access token into one Principal. principal.id and principal.orgId
//   together decide which uploads and jobs are the caller's (services/data/ownership.ts):
//   the organization's when the credential names one, personal ones otherwise.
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
// hand-minted JWT_SECRET tokens. A BOUNCER_APP_URL that is more than a bare http(s)
// origin answers the same 503. Neither mode configured at all: 503 not_configured,
// as in M1.
//
// Stage P2 adds the MCP route's OAuth face below: `requireMcpCaller` (the same
// authentication plus RFC 9728's WWW-Authenticate challenges) and the protected
// resource metadata document at /.well-known/oauth-protected-resource.

declare module "void" {
  interface CloudContextVariables {
    /** Who owns what: `principal.id` (`sub` in token mode) and the organization. */
    caller: Caller;
    /** Which mode authenticated the caller; read by `callerCan`. */
    authMode: CallerSource;
    /** The caller's principal. Null in token mode, which has no principal. */
    principal: Principal | null;
  }
}

/** The one gate's two configurations. Which one runs is decided by the env, not the caller. */
export type AuthMode = "bouncer" | "token";

/** How a request got in: one of the two modes, or a signed link, which holds no permissions. */
export type CallerSource = AuthMode | "link";

/** What a caller is allowed to do, set by `requireCaller` and read by every handler. */
type Checked = {
  /** The mode that authenticated the caller. */
  mode: AuthMode;
  caller: Caller;
  principal: Principal | null;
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
    await next();
  });
}

/**
 * The gate for the two routes a signed link may reach: part upload and result download
 * (services/results/links.ts). A request with an Authorization header, or any request while
 * LINK_SIGNING_SECRET is not set, goes through `requireCaller` as on every other route.
 * A request with a `signature` and no header acts as the row's owner and organization,
 * for this one operation on the row the path names. Permission, ownership and membership
 * were checked when the link was made and cannot be checked again here (there is no
 * credential to ask Bouncer about), so a revoked key's or removed member's links work
 * until they expire (docs/DECISIONS.md).
 */
export function requireCallerOrLink(permission: Permission, operation: LinkOperation) {
  const requireHeader = requireCaller(permission);
  return defineMiddleware(async (c, next) => {
    const secret = usableLinkSecret(env.LINK_SIGNING_SECRET);
    const signature = c.req.query("signature");
    if (!secret || signature === undefined || c.req.header("authorization") !== undefined) {
      return requireHeader(c, next);
    }
    const id = c.req.param("id") ?? "";
    const table = operation === "put-parts" ? "uploads" : "jobs";
    const owner = await ownerOfRow(primarySql(), table, id);
    const valid =
      owner !== undefined &&
      (await verifyLink(
        secret,
        operation,
        // A download link names one output, so it opens no other.
        operation === "get-result" ? resultLinkId(id, c.req.param("n")) : id,
        owner.id,
        c.req.query("expires"),
        signature,
      ));
    // One answer for a bad, expired or unknown link, so it says nothing about the row.
    if (!valid) {
      return errorResponse(
        new ApiError(
          "unauthorized",
          "This link is invalid or has expired. Call the MCP tool again for a new one " +
            "(refresh_upload_links for uploads, get_result for downloads).",
        ),
      );
    }
    c.set("caller", owner);
    // A link is neither mode: with no principal, callerCan refuses it everything.
    c.set("authMode", "link");
    c.set("principal", null);
    await next();
  });
}

/**
 * True when the caller may act with `permission`. `mode` must be the one that
 * authenticated the caller, not something inferred from the principal: token mode
 * grants everything (its M1 contract, and it has no principal); Bouncer mode asks the
 * principal's effective permissions, and a null principal is refused — in Bouncer mode
 * no principal means nobody was authenticated, never "grant". Both HTTP routes
 * (through `requireCaller`) and MCP tools (mcp/tools.ts) decide through this one
 * function, so the two interfaces cannot drift.
 */
export function callerCan(
  mode: CallerSource,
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

/**
 * The Bouncer env values, read by the gate and the metadata route alike: both URLs,
 * "unset" when neither is configured, or the ApiError for a configuration that must
 * fail closed.
 */
function bouncerUrls(): { authUrl: string; audience: string } | "unset" | ApiError {
  const authUrl = env.BOUNCER_AUTH_URL;
  const appUrl = env.BOUNCER_APP_URL;
  if (!authUrl && !appUrl) return "unset";
  if (!authUrl || !appUrl) {
    const missing = authUrl ? "BOUNCER_APP_URL" : "BOUNCER_AUTH_URL";
    return new ApiError(
      "auth_unavailable",
      `Bouncer auth needs both BOUNCER_AUTH_URL and BOUNCER_APP_URL; ${missing} is not set.`,
    );
  }
  const audience = bareOrigin(appUrl);
  if (audience === null) {
    // The value is left out: a mistyped URL can carry a password or a token.
    return new ApiError(
      "auth_unavailable",
      "BOUNCER_APP_URL must be a bare http(s) origin, with no path, query or fragment.",
    );
  }
  return { authUrl, audience };
}

/**
 * The app's origin as configured, without its optional trailing slash, or null when
 * the value is anything more than an http(s) origin. The audience is the one string
 * behind the kit's audience, the metadata document's `resource` and the
 * `resource_metadata` URL (clients send `resource` as RFC 8707's parameter, which
 * comes back as the token's `aud`). A path or query would build a metadata URL that
 * no route serves. The text is checked as well as parsed because `new URL` forgives
 * an empty `?` or `#`, backslashes and surrounding spaces.
 */
function bareOrigin(value: string): string | null {
  if (!/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value) || !URL.canParse(value)) return null;
  return value.replace(/\/$/, "");
}

/** Reads the Bouncer env values, or the ApiError that fail-closes every route. */
function bouncerConfig(): { mode: "bouncer"; kit: Kit } | { mode: "token" } | ApiError {
  const urls = bouncerUrls();
  if (urls === "unset") return { mode: "token" };
  // A half-switched or malformed deployment answers 503 rather than running token
  // mode: falling back would quietly reopen the API to hand-minted JWT_SECRET tokens
  // exactly when the operator believes Bouncer keys are required.
  if (urls instanceof ApiError) return urls;
  try {
    return { mode: "bouncer", kit: bouncerKit(urls) };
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
): Promise<Checked | ApiError> {
  const { principal, error } = await authKit.authenticate(request);
  if (principal === null) return authRefusal(error);
  if (permission !== undefined && !callerCan("bouncer", principal, permission)) {
    return missingPermission(permission);
  }
  return { mode: "bouncer", caller: { id: principal.id, orgId: principal.orgId }, principal };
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

/** Returns the caller (`sub`, no organization) of a valid token, or the ApiError explaining the refusal. */
async function checkToken(header: string | undefined): Promise<Checked | ApiError> {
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
  return { mode: "token", caller: { id: payload.sub, orgId: null }, principal: null };
}

// --- MCP OAuth face (stage P2) ------------------------------------------------------

/** The shape of the metadata document (RFC 9728 section 2). */
export type ProtectedResourceMetadata = {
  /** The app's resource identifier: its origin, the one OAuth audience. */
  resource: string;
  /** Issuer identifiers of the authorization servers that can issue tokens for it. */
  authorization_servers: string[];
  /** The scopes authorization requests can name, exactly the app's permissions. */
  scopes_supported: Permission[];
  /** How a bearer token may be sent; only the Authorization header is accepted. */
  bearer_methods_supported: string[];
  /** Display name, shown on the authorization server's consent page. */
  resource_name: string;
};

/**
 * The RFC 9728 document served at `/.well-known/oauth-protected-resource`: what an MCP
 * client reads to find the authorization server and the scopes to ask for
 * (docs/research/auth-with-bouncer.md section 4). Only Bouncer mode has one — token
 * mode has no OAuth, so the route answers 404 instead — and a half-switched or
 * malformed env answers the same 503 as the gate, never a document naming a server that cannot issue
 * tokens for this app.
 */
export function protectedResourceMetadata(): ProtectedResourceMetadata | ApiError {
  const urls = bouncerUrls();
  if (urls instanceof ApiError) return urls;
  if (urls === "unset") {
    return new ApiError("not_found", "There is no OAuth metadata in token mode.");
  }
  return {
    // The resource identifier is the configured audience: the one string clients send
    // as RFC 8707's `resource` parameter, which the kit then checks as the token's aud.
    resource: urls.audience,
    // The auth server's issuer identifier (RFC 8414): its origin, as the kit checks iss.
    authorization_servers: [new URL(urls.authUrl).origin],
    scopes_supported: [...ALL_PERMISSIONS],
    // The gate reads the Authorization header only, never body or query (RFC 6750 §2).
    bearer_methods_supported: ["header"],
    resource_name: "Paparazzi",
  };
}

/**
 * The MCP route's gate: the same authentication as `requireCaller`, wearing the OAuth
 * face the MCP spec requires (docs/research/auth-with-bouncer.md section 4). Its 401s
 * carry a Bearer challenge pointing at the metadata document and naming the scopes
 * (RFC 9728 §5.1; the discovery an MCP client needs arrives with the refusal itself),
 * and a caller who authenticated but holds none of Paparazzi's permissions is refused
 * with 403 `error="insufficient_scope"` naming them: every tool needs one of the two,
 * so such a caller can do nothing here, and the MCP spec's step-up flow wants that
 * answer as one 403 rather than a tool error each. Token mode has no OAuth to
 * advertise, so its answers are exactly `requireCaller`'s.
 */
export function requireMcpCaller() {
  return defineMiddleware(async (c, next) => {
    const config = bouncerConfig();
    // A broken or half-set Bouncer configuration is fail-closed exactly like the HTTP
    // gate, and carries no challenge: there is no working OAuth to point at.
    if (config instanceof ApiError) return errorResponse(config);
    if (config.mode === "token") {
      const checked = await checkToken(c.req.header("authorization"));
      if (checked instanceof ApiError) return errorResponse(checked);
      c.set("caller", checked.caller);
      c.set("authMode", checked.mode);
      c.set("principal", checked.principal);
      await next();
      return;
    }
    const checked = await checkBouncer(config.kit, c.req.raw, undefined);
    if (checked instanceof ApiError) {
      return errorResponse(checked, mcpChallenge(config.kit.config.audience, checked, c.req.raw));
    }
    if (!holdsAnyPaparazziPermission(checked.principal)) {
      return errorResponse(
        missingEveryPermission(),
        insufficientScopeChallenge(config.kit.config.audience),
      );
    }
    c.set("caller", checked.caller);
    c.set("authMode", checked.mode);
    c.set("principal", checked.principal);
    await next();
  });
}

/** The refusal a caller with none of Paparazzi's permissions gets on the MCP route. */
function missingEveryPermission(): ApiError {
  return new ApiError(
    "forbidden",
    `Your key or token holds none of Paparazzi's permissions: ${ALL_PERMISSIONS.join(", ")}.`,
  );
}

/**
 * True when the principal may do something on the MCP route at all: it holds at least
 * one of Paparazzi's permissions. The tools still check their own, so a read-only key
 * passes here and keeps its read tools — this check only refuses the caller for whom
 * every tool would refuse. A null principal cannot reach here (checkBouncer refuses
 * it first) and callerCan refuses one anyway: fail closed.
 */
function holdsAnyPaparazziPermission(principal: Principal | null): boolean {
  return ALL_PERMISSIONS.some((permission) => callerCan("bouncer", principal, permission));
}

/**
 * The challenge for a refusal on the MCP route, or null when none belongs there. Only
 * the 401s carry one: the 503s (auth server unreachable, rate limited) mean "retry",
 * not "sign in", and the kit's CSRF 403 is an origin problem, not a scope one. A
 * credential that arrived but failed is named `invalid_token`; RFC 6750 §3 leaves
 * requests without any credential a plain challenge.
 */
function mcpChallenge(audience: string, refusal: ApiError, request: Request): string | null {
  if (refusal.code !== "unauthorized") return null;
  return bearerChallenge(audience, request.headers.has("authorization"));
}

/** The Bearer challenge on the MCP route's 401s (RFC 9728 §5.1, RFC 6750 §3). */
function bearerChallenge(audience: string, credentialPresent: boolean): string {
  const params = [
    ...(credentialPresent ? ['error="invalid_token"'] : []),
    `resource_metadata="${metadataUrl(audience)}"`,
    `scope="${scopeList()}"`,
  ];
  // RFC 9110: one space after the auth scheme, then the comma-separated auth-params.
  return `Bearer ${params.join(", ")}`;
}

/** The challenge on the MCP route's 403: the scopes this caller lacks (MCP spec,
 * "Runtime Insufficient Scope Errors"). */
function insufficientScopeChallenge(audience: string): string {
  return `Bearer error="insufficient_scope", scope="${scopeList()}", resource_metadata="${metadataUrl(audience)}"`;
}

/**
 * The metadata document's URL: RFC 9728 §3.1's insertion of the well-known string into
 * the resource identifier. The identifier is the app's origin, so this is the root
 * well-known path (plan decision 10.3 A), where routes/.well-known/ serves it.
 */
function metadataUrl(audience: string): string {
  return `${audience}/.well-known/oauth-protected-resource`;
}

/** The scopes a caller needs on the MCP route, as one RFC 6750 §3 scope string. */
function scopeList(): string {
  return ALL_PERMISSIONS.join(" ");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
