# Upstream issues

Drafts of issues to report to the projects Paparazzi depends on. Each draft says where
it is going and whether it has been filed. When an issue is filed, add its link here
and in `docs/REFERENCES.md`.

None filed yet. Drafts are below; the rest are candidates:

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
  Node 26 on Linux, so `npm ci` needs `make` and a C++ compiler there. With npm 11.20+
  it also needs an `allowScripts` entry (added 2026-11-07, DECISIONS).
- Void: `void deploy` sometimes fails with "Cloudflare Container image push failed" and no
  further detail, in the console or the JSONL log; a retry worked each time (two of three
  deploys on 2026-11-07). Worth a draft if it keeps happening: at least the log should
  carry the registry's error.

## Draft: `void deploy` refuses to create R2 buckets, and the docs do not say so

- **Goes to:** Void
- **Status:** not filed
- **Void version:** 1.4.0. At 1.14.0 the guard message and the single `desired.r2`
  object are still in the source (read 2026-12-10, not reproduced). Reproduce before filing.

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
- **Void version:** 1.4.0 (`@cloudflare/sandbox` 1.0.2). At 1.14.0 (`@cloudflare/sandbox`
  1.0.3) the `SandboxClient` type still has no mount operation (checked 2026-12-10).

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

## Draft: ctt-cli cannot read TGA files

- **Goes to:** ctt (https://github.com/cwfitzgerald/ctt)
- **Status:** not filed
- **Version:** ctt-cli 0.6.1

`ctt in.tga -o out.dds -f bc7` fails with `input decoding error: The image format could
not be determined` for valid TGA files, with or without the TGA 2.0 footer (tested
2026-11-06 with a 64x64 uncompressed 32-bit TGA).

Why, from the 0.6.1 source: ctt-cli enables the `image` crate's default decoders, which
include TGA, but decodes with `image::load_from_memory(data)` (`src/lib.rs`, around line
444). That guesses the format from content only, and TGA has no signature. Suggested
fix: when guessing fails, fall back to the input file's extension
(`ImageFormat::from_path` with `load_from_memory_with_format`).

## Draft: ctt cannot re-encode block-compressed DDS or KTX2 inputs

- **Goes to:** ctt
- **Status:** not filed
- **Version:** ctt-cli 0.6.1

Re-encoding a compressed texture fails. `ctt in.dds -o out.dds -f bc1` with a BC7 input
gives `unsupported pixel format conversion: passthrough: input format BC7_SRGB_BLOCK
does not match target BC1_RGBA_SRGB_BLOCK`; asking for `-f rgba8unorm` gives the same
error, and adding `--mipmap` gives `cannot swizzle or mipmap a compressed input; decode
it to an uncompressed format first`. There seems to be no way to decode a compressed
input. Request: decode BC (and ETC/ASTC where an encoder's decoder exists) inputs to an
uncompressed intermediate so they can be re-encoded or mipmapped.

## Draft: signed BC6H (`bc6hsf`) is much less accurate than unsigned

- **Goes to:** ctt (the encoder is AMD Compressonator)
- **Status:** not filed
- **Version:** ctt-cli 0.6.1

A constant 4x4 block of linear 0.1 encoded with `-f bc6hsf` decodes to 0.0713 (GPU
decode); `bc6h` decodes to 0.0999. On a 1k sky panorama the median relative error is 5.6%
for `bc6hsf` and 0.2% for `bc6h`. `--quality slow` and `bc6h-mode-mask` change nothing
measurable.

## Draft: the Intel ETC1 kernel reads uninitialised memory, so output varies between runs

- **Goes to:** ctt (it ships the Intel ISPC kernel in `ctt-intel-texture-compressor`; the
  same code is in Intel's original ISPCTextureCompressor `kernel.ispc`)
- **Status:** not filed
- **Version:** ctt-cli 0.6.1, ctt-intel-texture-compressor 0.6.1

`ctt in.png -o out.ktx2 -f etc1 --mipmap` (also `etc2_rgb`, which uses the same encoder)
does not always write the same bytes for the same input. With our 64x64 test image, 15 of
60 runs on Windows (Ryzen, AVX-512) and about one run in ten on Linux (EPYC, AVX2) gave a
different level 0, each time in a few blocks and often a different set. With `-t 1` all
60 runs matched.

Cause: in `compress_etc1_half_7`, `float colors[4][10]` is zeroed only for `p < 7`.
`colors[q][7 + p]` (the mean of bin `q`) is set only when the bin has pixels, but
`optimize_center` and the error loop after it read it for every bin and multiply by the
bin's count, which is 0 for an empty bin. If the leftover stack value is Inf, NaN or large
enough to overflow when squared, `0 * Inf` gives NaN, and that candidate is silently
dropped. What is left on each worker thread's stack depends on what that thread ran before,
so with several threads the result changes from run to run.

Fix: zero the whole array:

```
for (uniform int p = 0; p < 10; p++)
for (uniform int q = 0; q < 4; q++) colors[q][p] = 0;
```

Tested by building ctt 0.6.1 with `ispc-build-from-source` and this one change (ISPC
1.32.0): 100 of 100 runs gave identical files, the same bytes the unpatched kernel writes
most of the time. Related, in the same function and in `compress_etc1_half_1`:
`best_qcenter` and `best_qbits` are left unset when no candidate beats the starting error,
for example when every candidate's error is NaN; initialising them would make that case
deterministic too.
