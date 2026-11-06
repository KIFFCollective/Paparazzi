import { defineEnv, string } from "void/env";

// Server values. Set production values with `void secret put <NAME>`; local values go in .env.
export default defineEnv({
  // Bearer token for the M0 probe route (routes/api/m0/probe.ts). Optional: when it is
  // not set, the route answers 404. Remove together with the route at the end of M0.
  M0_PROBE_TOKEN: string().optional(),

  // R2 S3 API key pair (R2 > Manage API tokens, Object Read & Write on both buckets).
  // Used only to mount bucket prefixes in the sandbox (SPEC 5.4 option A). The sandbox
  // never sees them: the Worker's S3Gateway signs each request. Optional until the mount
  // test decides whether option A is used.
  R2_ACCESS_KEY_ID: string().optional(),
  R2_SECRET_ACCESS_KEY: string().optional(),
});
