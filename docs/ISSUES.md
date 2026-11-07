# Upstream issues

Drafts of issues to report to the projects Paparazzi depends on. Each draft says where
it is going and whether it has been filed. When an issue is filed, add its link here
and in `docs/REFERENCES.md`.

None filed yet. Two drafts are below; the rest are candidates found in M0:

- Void: no way to mount R2 in a sandbox (`S3Mount`) through `getSandbox()`. Confirmed
  2026-11-06, not yet filed. See the draft below.
- Void: whether `nodejs_compat` is required for `void/sandbox` is not documented.
- Void: `void deploy` does not create R2 buckets, and the deployment guide does not say
  so. Confirmed 2026-11-06, not yet filed. See the draft below.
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

## Draft: `void deploy` refuses to create R2 buckets, and the docs do not say so

- **Goes to:** Void
- **Status:** not filed
- **Void version:** 1.4.0

On a first deploy, `void deploy` created the D1 database and the queue on its own
(the deploy log shows `cloudflare_provisioned: d1:created, queue:created`). It then
stopped before uploading the Worker with:

```
Cloudflare R2 bucket paparazzi-uploads is unavailable; refusing automatic provisioning.
```

The buckets are declared under `cloudflare.r2_buckets` in `void.config.ts`.

Why, from the source (2026-11-06):

- The error comes from `assertExistingProvisionableResources` in
  `packages/void/src/cli/cloudflare-operation-process.ts` (around line 446 on main). It
  is a guard, not the provisioner: `cf` 1.0.0-beta.5 turns on Wrangler's automatic
  provisioning for every prebuilt upload, so Void checks that each named R2 bucket
  already exists and refuses rather than let the upload create it.
- Void's own provisioning step (`provisionCloudflareResources`, fed by the `desired`
  set built in the deploy command; read in the installed 1.4.0 build) supports exactly
  one R2 bucket: the inferred `void/storage` binding (`STORAGE`, or the
  `inference.bindings` override), named `<worker>-storage`. `desired.r2` is a single
  object, not a list.
- Entries in `cloudflare.r2_buckets` are passed through to the Wrangler config but are
  never added to `desired`, so they are never provisioned. The guard then finds them
  missing. D1 is different: an authored `cloudflare.d1_databases` name is read into
  `desired.d1`, which is why our database was created.

So the behaviour is consistent but undocumented: Void creates the one inferred bucket
and expects every explicitly declared bucket to exist already.

By the time the deploy stopped, the D1 migrations had already run, so a fix-and-retry
was needed. The workaround is to create the buckets with `wrangler r2 bucket create`
and deploy again.

Ask, in order of preference:

1. Provision every `cloudflare.r2_buckets` entry the way an authored
   `cloudflare.d1_databases` name is provisioned (make `desired.r2` a list).
2. Otherwise, document it: the Cloudflare integration guide and `config.md` should say
   that only the inferred `STORAGE` bucket is created and declared buckets must exist
   first. The error could say so too, e.g. "declared R2 buckets are not created; run
   `wrangler r2 bucket create <name>`".
3. Either way, run the existence check before D1 migrations, so a missing bucket does
   not stop the deploy after the schema has changed.

Duplicate check (2026-11-06, GitHub search of voidzero-dev/void issues and PRs): no
existing issue. Related: #273 (merged July 2026) says `--provision` creates "the
inferred D1 / KV / R2 / Queues" resources. Our buckets are declared explicitly under
`cloudflare.r2_buckets`, not inferred, and the source confirms that is why they are
skipped (see above).

## Draft: no way to use the Sandbox SDK's `S3Mount` through `getSandbox()`

- **Goes to:** Void
- **Status:** not filed
- **Void version:** 1.4.0 (`@cloudflare/sandbox` 1.0.2)

`void/sandbox` re-exports `S3Mount` and `S3Gateway` from `@cloudflare/sandbox`, and the
API reference lists "the SDK 1.0 file, backup, and mount helpers". But nothing in an
app can use the mount helper:

- `S3Mount` takes the Durable Object's container handle (`exec` and
  `interceptOutboundHttp`) plus an `S3Gateway` service binding. It has to run inside the
  sandbox Durable Object.
- The `SandboxClient` from `getSandbox()` offers only `exec`, `run`, `files`, `fetch`,
  `running` and `destroy`. Void's `invoke` operations inside `SandboxContainer` cover
  exec, files, fetch, destroy and running, with no mount operation.
- The container handle is a protected getter on Void's generated `SandboxV1` class.
- The docs describe no way to export a `WorkerEntrypoint` such as `S3Gateway` from the
  generated Worker.

Our use: mount `uploads/<jobId>/` read-only and `outputs/<jobId>/` read-write in a
sandbox with `enableInternet: false`, so large files skip the Worker. We use streamed
`writeFile` and `readFile` instead (150 MiB works both ways).

Ask: a mount option on `getSandbox()` (or a `sandbox.mount()` method) that takes an R2
binding or S3 credentials from server env, with Void wiring up `S3Gateway`. Otherwise,
say in the sandboxes guide that mounts are not supported yet, and drop "mount helpers"
from the API reference until they work.

Duplicate check (2026-11-06): no existing issue or PR mentions `S3Mount`, `S3Gateway`
or mounting R2 in a sandbox. #433 (unfinished advertised features) does not cover it.
