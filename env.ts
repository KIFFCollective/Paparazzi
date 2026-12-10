import { defineEnv, number, string } from "void/env";

// Server values. Set production values with `void secret put <NAME>`; local values go in .env.
export default defineEnv({
  // HMAC key for the HS256 tokens that gate the API (server/auth.ts). Optional so the
  // app starts without it; API routes answer 503 until it is set. At least 32 random
  // bytes. Mint tokens with scripts/mint-token.ts.
  JWT_SECRET: string().optional(),

  // How many of one owner's jobs may be queued or running at once
  // (server/services/jobs.ts). Queued jobs count because they reserve the owner a
  // place in the queue; running ones are whole sandboxes. Default 3; override per
  // deployment with `void secret put MAX_CONCURRENT_JOBS_PER_OWNER`.
  MAX_CONCURRENT_JOBS_PER_OWNER: number().default(3),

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
