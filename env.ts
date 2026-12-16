import { defineEnv, string, url } from "void/env";

// Server values. Set production values with `void secret put <NAME>`; local values go in .env.
export default defineEnv({
  // HMAC key for the HS256 tokens that gate the API in token mode (server/edge/auth.ts).
  // Optional so the app starts without it; API routes answer 503 until it is set. At
  // least 32 random bytes. Mint tokens with scripts/mint-token.ts.
  //
  // Token mode runs whenever both Bouncer URLs are unset: self-hosting, local
  // development and CI never contact KIFF (docs/research/auth-with-bouncer.md
  // section 7). When you switch a deployment to Bouncer mode, remove this secret
  // from production so no hand-minted token can authenticate any more.
  JWT_SECRET: string().optional(),

  // HMAC key for the short-lived signed links the MCP tools return, so a client that
  // cannot send its token from a shell can still move files (server/services/results/links.ts).
  // Optional and separate from every other secret: without it, or shorter than 32
  // characters, the tools return plain URLs that need the Authorization header.
  // Changing it ends every link already handed out.
  LINK_SIGNING_SECRET: string().optional(),

  // Bouncer mode (docs/research/auth-with-bouncer.md sections 3, 5, 7). Set both
  // values and the API gate switches from token mode to Bouncer: a session cookie, a
  // `bnc_` API key or an OAuth access token becomes one Principal, and the owner of
  // uploads and jobs becomes principal.id. The issuer is the auth server's origin,
  // so no separate issuer variable is needed. Set either value without the other and
  // every protected route answers 503 auth_unavailable: one half alone is never a
  // working configuration and never falls back to token mode.
  // Base URL of the Bouncer auth server, for example `https://auth.kiff.website`.
  // Local Bouncer runs on `http://localhost:5180`.
  BOUNCER_AUTH_URL: url().optional(),
  // This app's own origin, Paparazzi's OAuth audience. One audience for the HTTP API
  // and /api/mcp alike (plan decision 10.3), so an MCP client's token also works on
  // the part-upload routes. Must match the entry the auth server lists in
  // AUTH_OAUTH_RESOURCES. Must be a bare http(s) origin (a trailing slash is
  // stripped); anything more answers 503 (server/edge/auth.ts).
  BOUNCER_APP_URL: url().optional(),

  // How many jobs may be queued or running at once for one organization, or for one
  // person's own jobs outside any (server/services/jobs/submit.ts). Queued jobs count because
  // they reserve a place in the queue; running ones are whole sandboxes. Default 3; override per
  // deployment with `void secret put MAX_CONCURRENT_JOBS_PER_OWNER`.
  // Must be a positive integer: zero would refuse every submit, negatives and
  // fractions would silently misbehave (PR #7 review follow-up 5).
  MAX_CONCURRENT_JOBS_PER_OWNER: positiveInteger().default(3),

  // Opt-in metrics (README "Metrics", server/services/metrics/events.ts). Unset or "off"
  // records nothing. "analytics-engine" also needs the METRICS and METRICS_OPS bindings;
  // "console" logs events, for local use.
  KIFF_METRICS: string().optional(),

  // Bearer token for the M0 probe route (routes/api/m0/probe.ts). Optional: when it is
  // not set, the route answers 404. Remove together with the route.
  M0_PROBE_TOKEN: string().optional(),

  // R2 S3 API key pair (R2 > Manage API tokens, Object Read & Write on both buckets).
  // For mounting bucket prefixes in the sandbox (SPEC 5.4 option A), where the Worker's
  // S3Gateway would sign each request. Unused: Void's sandbox client has no mount
  // operation (found at 1.4.0, still so at 1.14.0; DECISIONS 2026-11-06). Kept declared so the secrets can stay until Void supports mounts.
  R2_ACCESS_KEY_ID: string().optional(),
  R2_SECRET_ACCESS_KEY: string().optional(),
});

// A Standard Schema v1 validator for positive integers, used by env.ts because Void's
// built-in `number()` accepts zero, negatives and fractions. Any Standard Schema is
// accepted by defineEnv (void/docs/guide/env-vars.md). The shape mirrors the one the
// internal helpers return, so `.optional()` and `.default()` work the same way.
type StandardIssue = { message: string };
type StandardSuccess = { value: number };
type StandardFailure = { issues: StandardIssue[] };
type StandardResult = StandardSuccess | StandardFailure;

function positiveInteger(): {
  "~standard": { version: 1; vendor: string; validate(value: unknown): StandardResult };
  optional(): {
    "~standard": { version: 1; vendor: string; validate(value: unknown): StandardResult };
  };
  default(value: number): {
    "~standard": { version: 1; vendor: string; validate(value: unknown): StandardResult };
  };
} {
  return {
    ...buildPositiveInteger({ optional: false }),
    optional() {
      return buildPositiveInteger({ optional: true });
    },
    default(value: number) {
      return buildPositiveInteger({ optional: false, defaultValue: value });
    },
  };
}

function buildPositiveInteger(state: { optional: boolean; defaultValue?: number }): {
  "~standard": { version: 1; vendor: string; validate(value: unknown): StandardResult };
} {
  return {
    "~standard": {
      version: 1 as const,
      vendor: "paparazzi",
      validate(value: unknown): StandardResult {
        if (value === undefined || value === null || value === "") {
          if (state.defaultValue !== undefined) return { value: state.defaultValue };
          if (state.optional) return { value: undefined as unknown as number };
          return { issues: [{ message: "Required" }] };
        }
        // Env values arrive as strings from .env or the shell; coerce anything else.
        const raw = typeof value === "string" ? value : String(value as string | number | boolean);
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) {
          return { issues: [{ message: `Expected a positive integer, got "${raw}"` }] };
        }
        return { value: n };
      },
    },
  };
}
