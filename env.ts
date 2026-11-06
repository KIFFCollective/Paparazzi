import { defineEnv, string } from "void/env";

// Server values. Set production values with `void secret put <NAME>`; local values go in .env.
export default defineEnv({
  // Bearer token for the M0 probe route (routes/api/m0/probe.ts). Optional: when it is
  // not set, the route answers 404. Remove together with the route.
  M0_PROBE_TOKEN: string().optional(),

  // R2 S3 API key pair (R2 > Manage API tokens, Object Read & Write on both buckets).
  // For mounting bucket prefixes in the sandbox (SPEC 5.4 option A), where the Worker's
  // S3Gateway would sign each request. Unused: Void 1.4.0 cannot mount (DECISIONS
  // 2026-11-06). Kept declared so the secrets can stay until Void supports mounts.
  R2_ACCESS_KEY_ID: string().optional(),
  R2_SECRET_ACCESS_KEY: string().optional(),
});
