import { defineConfig } from "void/config";

export default defineConfig({
  // Screen readers pick their pronunciation from the page language.
  head: { htmlAttrs: { lang: "en" } },

  worker: {
    compatibility_date: "2026-11-01",
    // No compatibility flags needed: Void adds nodejs_compat (which the Sandbox SDK
    // requires) on its own. Checked in M0, see docs/DECISIONS.md.
  },

  // The converter image: ctt, basisu and libvips in one sandbox (docs/SPEC.md 4 and 5).
  // Void supports one sandbox block per app, so every job uses this image and size.
  sandbox: {
    image: "./container/Dockerfile",
    instanceType: "standard-4",
  },

  cloudflare: {
    // The account KIFF deploys to, the same value as resolved.account_id in void.lock.json.
    // Pinned so a deploy from a new machine or CI cannot pick another account. Deploying
    // to your own account: see README "Deploy".
    account_id: "2410c4a296b515d5b4d9084926ecc4f2",

    // How the Worker is reached, pinned to the live values (2026-11-06). Void refuses to
    // deploy over routes or visibility it has no record of (docs/DECISIONS.md), so these
    // must match Cloudflare. Change them here, never in the dashboard.
    workers_dev: true,
    preview_urls: true,
    // The public hostname. BOUNCER_APP_URL and the auth server's token audience must match it.
    routes: [{ pattern: "paparazzi.kiff.website", custom_domain: true }],

    // No observability block: Workers Logs stay off unless someone opts in. Anyone who
    // does must set { enabled: true, redact_query_string: true } together, because signed
    // links carry their signature in the query string (docs/SPEC.md 7.2).

    // Two buckets so each has its own lifecycle rules (docs/SPEC.md 6.1).
    // Code wraps them with createStorage(env.UPLOADS) and createStorage(env.OUTPUTS).
    // Both buckets must exist before `void deploy`: Void creates D1 and queues but not
    // buckets declared here (checked in M0, docs/ISSUES.md).
    // Cloudflare Images, for the unbilled `.info()` call only (docs/SPEC.md 7.3 and 12).
    // Void accepts the key but does not document it (checked at 1.14.0): re-check after a
    // Void upgrade. Without it, inspect_upload answers without width and height.
    images: { binding: "IMAGES" },

    r2_buckets: [
      { binding: "UPLOADS", bucket_name: "paparazzi-uploads" },
      { binding: "OUTPUTS", bucket_name: "paparazzi-outputs" },
    ],
  },
});
