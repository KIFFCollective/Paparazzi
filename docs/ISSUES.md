# Upstream issues

Drafts of issues to report to the projects Paparazzi depends on. Each draft says where
it is going and whether it has been filed. When an issue is filed, add its link here
and in `docs/REFERENCES.md`.

None yet. Candidates to watch in M0:

- Void: no documented way to mount R2 in a sandbox (`S3Mount`) through `getSandbox()`.
- Void: whether `nodejs_compat` is required for `void/sandbox` is not documented.
- Void: whether `void deploy` provisions R2 buckets declared under `cloudflare.r2_buckets`.
- Void: depends on `@cloudflare/sandbox` `^1.0.2`, so installs can resolve a newer SDK
  than the `sandbox-shim` 1.0.2 in `node_modules/void/sandbox.Dockerfile`. An exact pin,
  or a note on which helper version to use, would avoid a mismatch.
- Void / wrangler Vite plugin: local container development fails on Windows with
  "Local development with containers is currently not supported on Windows". Void's
  sandbox guide does not mention this; worth a line in the docs.
- Local dev (wrangler / workerd): every sandbox run leaves a `cloudflare/proxy-everything`
  sidecar container running until the dev server stops, even after `sandbox.destroy()`.
  Local only; stopping the dev server removes them.
- better-sqlite3 13.0.3 (pulled in by Void's database tooling) has no prebuilt binary for
  Node 26 on Linux, so `npm ci` needs `make` and a C++ compiler there.
