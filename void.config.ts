import { defineConfig } from "void/config";

export default defineConfig({
  worker: {
    compatibility_date: "2026-11-01",
    // Cloudflare's Sandbox SDK docs require nodejs_compat. Void's sandbox docs do not
    // say whether Void adds it, so it is set here explicitly. Remove it in M0 if Void
    // turns out to set it already. See docs/DECISIONS.md.
    compatibility_flags: ["nodejs_compat"],
  },

  // The converter image: ctt, basisu and libvips in one sandbox (docs/SPEC.md 4 and 5).
  // Void supports one sandbox block per app, so every job uses this image and size.
  sandbox: {
    image: "./container/Dockerfile",
    instanceType: "standard-4",
  },

  cloudflare: {
    // Two buckets so each has its own lifecycle rules (docs/SPEC.md 6.1).
    // Code wraps them with createStorage(env.UPLOADS) and createStorage(env.OUTPUTS).
    // VERIFY in M0: whether `void deploy` creates custom buckets or they must exist first.
    r2_buckets: [
      { binding: "UPLOADS", bucket_name: "paparazzi-uploads" },
      { binding: "OUTPUTS", bucket_name: "paparazzi-outputs" },
    ],
  },
});
