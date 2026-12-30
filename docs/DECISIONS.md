# Decisions

One short entry per non-obvious choice. Newest at the bottom.

- 2026-11-05: Project name is Paparazzi. The converter image is "the beast" in docs;
  code calls it `converter`. M0 is called the Test shot.
- 2026-11-05: Stack is KIFF Full Stack Cloudflare (`docs/TECH_STACK.md`): Void 1.4.0 in
  native app mode, Vite+ 1.4.0, TypeScript 7.0.2, zod 4.6.7, D1, R2, npm with exact pins.
  Semantic Versioning, first release `0.1.0`.
- 2026-11-05: Target engine is "any", so the service writes DDS and KTX2. DDS is the
  default container; KTX2-only formats switch to KTX2 when the caller leaves
  `container` out, and are rejected when the caller asks for DDS.
- 2026-11-05: The converter runs as a Void Sandbox (a Cloudflare Container behind a
  Durable Object). This needs Workers Paid and Containers access, which breaks
  TECH_STACK principle 8 (free tier). Accepted as the cost of running native tools.
- 2026-11-05: Three tools, one per area: ctt for SDR and BC6H, basisu for ASTC HDR and
  Basis Universal outputs, libvips for animated and newer formats. sharp, bmp-js and
  bcn-encdec-wasm dropped because ctt and libvips cover them.
- 2026-11-05: One image holds all three tools. Void allows one sandbox block per app,
  the tools do not conflict, and chained steps run in one sandbox. Split SDR and HDR
  only if conflicts, cold starts or instance cost make it worth it (SPEC 4).
- 2026-11-05: BC6H stays with ctt. basisu's CLI writes BC6H only by transcoding a KTX2,
  while ctt encodes it directly with the Intel or AMD encoder.
- 2026-11-05: Uploads use R2 multipart through the Worker binding, 64 MiB parts, state
  in D1. Chosen over presigned URLs: no `aws4fetch`, no CORS, no account ID in URLs,
  auth on every part. Cost: all upload traffic passes through the Worker.
- 2026-11-05: Two R2 buckets, `paparazzi-uploads` and `paparazzi-outputs`, so each has
  its own lifecycle rules. Rule files live in `infra/r2/`, a folder TECH_STACK's repo
  layout does not list; added because the rules are deploy config that Void does not
  manage.
- 2026-11-05: Jobs run in a queue consumer that drives the sandbox. The consumer's
  15-minute wall-clock limit caps a job at a 13-minute budget. Workflows parked.
- 2026-11-05: HEIC input is out for now (HEVC patent question); AVIF stays. Research
  item in TODO.
- 2026-11-05: HDR outputs from SDR sources are rejected, not upconverted.
- 2026-11-05: Animated inputs become a texture array by default (`frames: "array"`).
- 2026-11-05: Pricing is its own milestone (M3), after the service works.
- 2026-11-05: Pinned at setup: ctt-cli 0.6.1; basisu commit
  `073eb6a0a34a23d77e75e54f41dcd9653a52da83` (master, tool version 2.50.0, newer than
  the `v2_50` tag at `9bebe16`); Sandbox helper 1.0.2; runtime base
  `node:26.12.1-trixie-slim`; libvips from Debian trixie (8.16.1 at time of writing,
  not pinned by version).
- 2026-11-05: M0 uses `crypto.randomUUID()` (v4) for job IDs as a placeholder.
  TECH_STACK asks for UUID v7; deciding on a package is an M1 item.
- 2026-11-05: `nodejs_compat` set in `void.config.ts` because Cloudflare's Sandbox SDK
  requires it and Void's docs do not say whether Void adds it. Recheck in M0.
- 2026-11-05: No Svelte, Better Auth or MCP packages yet. M0 needs none of them; they
  are added in the milestone that uses them.
- 2026-11-05: JPEG XL is decoded with `djxl` (Debian `libjxl-tools`, BSD-3-Clause), not
  libvips. `VIPS_BLOCK_UNTRUSTED` blocks libvips's JXL loader, and the vips CLI cannot
  unblock one loader; turning the block off would also open PDF, SVG and ImageMagick.
  Revisit: move JXL back to libvips if a later libvips marks the loader trusted, or if
  we start calling libvips through an API that can unblock single operations.
- 2026-11-05: Dockerfile FROM lines carry no `--platform` flag (Docker warns about
  constant values). Cloudflare runs linux/amd64; build on amd64 or pass `--platform`.
- 2026-11-05: `@cloudflare/sandbox` pinned to 1.0.2 with an npm override. Void declares
  `^1.0.2`, so npm resolved 1.0.3, while Void's reference image ships the 1.0.2 helper.
  Pinning keeps the SDK and the helper in the image on the same version.
- 2026-11-05: Job timestamps come from SQLite (`unixepoch()`), not JS. `Temporal` is not
  available in Node 25 (unit tests), and Workers support is checked by `/api/health`.
- 2026-11-05: Void's local container development does not run on Windows (it asks for
  WSL). Added `scripts/smoke-image.ts`, which runs the same planned steps against the
  image with plain Docker, so tool chains and timings are tested without Void.
- 2026-11-05: Tool help output is kept under `docs/tools/` (one file per tool version),
  so flags can be checked without building the image.
- 2026-11-05: basisu rejects ctt's uncompressed cubemap DDS. ASTC HDR cubemaps from
  panorama, cross or strip inputs are on hold until a decision (SPEC 3.3, 11).
- 2026-11-06: ASTC HDR cubemaps from panorama, cross or strip inputs use a small face
  splitter of our own (`container/tools/`, run with the image's Node, no dependencies)
  between ctt and basisu. Chosen over accepting only six separate face files. It only
  rewrites DDS headers and copies bytes, and rejects anything but one cube, one mip
  level and an uncompressed float format. Tested end to end on a real panorama.
- 2026-11-06: `container/tools` is type-checked and unit tested with the rest of the
  project (added to `tsconfig.json` include).
- 2026-11-06: Local development on Windows runs in WSL (Ubuntu, Node via nvm,
  build-essential) through `scripts/wsl-run.sh`, which syncs the Windows checkout into
  `~/paparazzi` and keeps separate Linux `node_modules`. Editing, git and `vp check` stay
  on Windows. Chosen over working from `/mnt/x` directly, because a WSL `npm install`
  there would replace the Windows native binaries and the 9p mount is slow.
- 2026-11-06: `nodejs_compat` removed from `void.config.ts`. Void appends it to the
  Worker config itself (checked in `node_modules/void/dist/index.mjs`), and the sandbox
  works without our flag.
- 2026-11-06: The full M0 chain runs locally through `getSandbox()`: dev route (sync and
  queue modes), queue consumer, both buckets, D1. All 11 presets pass.
- 2026-11-06: Researched better Windows/WSL options. Native Windows container dev is not
  coming soon (workers-sdk PR #14566 closed unmerged 2026-10-29; workerd PR #6859
  unmerged). Kept WSL for `vp dev` only and added `--watch` to `scripts/wsl-run.sh`: a
  2-second polling rsync (WSL gets no change events for files Windows writes), with
  nanosecond timestamp comparison so quick same-size edits are not missed. Edits reach
  the running dev server in 1 to 2 seconds. Mutagen (two-way sync) considered and left
  for later; it adds a tool on both sides for little gain while only `vp dev` runs in WSL.
- 2026-11-06: The first deployed queue test was started by hand, not through a route.
  `.dev.ts` routes are left out of production builds and the real job API is M1 work, so
  the input went to R2 with `wrangler r2 object put --remote`, the `queued` row went in
  with `wrangler d1 execute --remote`, and the message was sent with the Cloudflare Queues
  API (`POST /accounts/{id}/queues/{queue_id}/messages`; wrangler has no send command).
  No production test route was added. Later deployed tests (mount, cpuinfo, cold start)
  need a way to start a sandbox in production; decide that before writing it.
- 2026-11-06: Temporary M0 probe route, `POST /api/m0/probe?test=cpuinfo|coldstart|bigwrite`
  (`routes/api/m0/probe.ts`, `server/services/probes.ts`, `probe-checks.ts`). Chosen
  over a queue test mode and over waiting for M1, because the remaining deployed checks
  need answers before M1 design. It runs only the fixed probes, never caller-supplied
  commands, and checks a bearer token (`M0_PROBE_TOKEN`, optional in `env.ts`) in
  constant time. With no token set it answers 404. Remove all three files and the
  secret at the end of M0.
- 2026-11-06: Files move by Worker streaming (SPEC 5.4 option B), not an R2 mount.
  `S3Mount` must run inside the sandbox's Durable Object with an `S3Gateway` exported by
  the Worker, and Void 1.4.0 exposes neither: no mount operation on its client, the
  container handle is protected in its generated class, and no documented way to add
  Worker entrypoints. Building it on those internals was rejected as fragile. Option B
  is proven to 150 MiB each way. Revisit if Void adds mount support (issue drafted in
  `docs/ISSUES.md`). The R2 key pair secrets stay declared in `env.ts` but are unused.
- 2026-11-06: The probe route stays after M0 as a regression check on the deployed
  container, at the maintainer's request (this replaces "remove at the end of M0" in the
  entry above). It is retired when it stops being useful (`docs/TODO.md`).
- 2026-11-06: basisu is built with `-DBASISU_SSE=TRUE`. All 30 smoke outputs (11 presets,
  three quality levels) are byte-identical with and without it, and the HDR presets show
  no speed change (`high` UASTC HDR 4x4 on a 2k EXR: about 6.0 s either way). basisu's SSE
  code targets its LDR encoders, so the gain would come with Basis Universal outputs
  (M2). Kept because outputs are unchanged and Cloudflare hosts have SSE 4.1.
- 2026-11-06: Three SPEC 11 items listed under "To test in M0" (cubemap face orientation
  in ctt's cross and strip slicing, basisu HDR mipmap filtering, ctt edge padding) moved
  to M1. They are quality questions for the routing table, not foundation checks, and no
  M0 checklist item covered them.
- 2026-11-06: `workers_dev`, `preview_urls` and `routes` are set in `void.config.ts`, pinned
  to the live values (true, true, none). A deploy after setting secrets stopped with
  "dashboard-managed routes or visibility that Void cannot safely republish", although
  nothing was changed in the dashboard. Void's Cloudflare guide says to declare these
  fields; that changes nothing about how the Worker is reached. Cause not confirmed: the
  two earlier deploys passed, and the secrets were set in between.
- 2026-11-06: M0 closed. basisu runs about 3.5 times slower on a Cloudflare `standard-4`
  sandbox than on the local desktop (`high` UASTC HDR 4x4 on a 2k EXR: 20.8 s against
  about 6 s), so local timings in SPEC 3.4 understate production. The M1 time budget and
  quality presets should use Cloudflare timings, measured with the probe route or a
  queued job.
- 2026-11-06: M1 decisions, made before starting. Outputs: the submit API takes
  `outputs: [...]` but v1 accepts exactly one entry, so batches can come later without
  breaking clients. Inputs: `inputs: uploadId[]` in the API and the jobs table, exactly
  one accepted in M1; six faces and multi-file arrays later. Frame cap 256, the array
  size Vulkan and OpenGL ES 3.0 guarantee everywhere.
- 2026-11-06: M1 routes are gated by an HS256 JWT verified with `hono/jwt` (Hono is
  already a dependency), signed with a `JWT_SECRET` Worker secret and minted by a local
  script. Chosen over a single shared token because `sub` gives each caller an
  identity, stored as the owner of uploads and jobs from M1, and `exp` makes handed-out
  tokens expire. Revocation is all-or-nothing (rotate the secret). M2 adds ownership
  checks and moves verification to Better Auth.
- 2026-11-06: UUID v7 comes from the `uuid` npm package (exact pin), chosen by the
  maintainer over a local implementation. `@modelcontextprotocol/server` 2.3.1 is
  approved, installed only when the MCP route is built (M1b).
- 2026-11-06: M1 is split into M1a (uploads, downloads, sniffing, routing, validation,
  HTTP API, JWT gate) and M1b (lifecycle hardening, cost check, streamed outputs, MCP,
  smoke scripts), because the original list was too large for one session.
- 2026-11-06: `fuse3` and `s3fs` removed from the converter image, since R2 mounts are
  not possible through Void (option B is used). All 11 image smoke presets still pass.
  Add them back only if SPEC 5.4 option A returns.
- 2026-11-06: TGA detection: the name gates the check, the bytes decide. TGA has no
  signature, so the sniffer runs a strict 18-byte header check only for `.tga` names.
  TGA is then rejected anyway: no tool in the image reads it (ctt-cli guesses formats
  from content with `image::load_from_memory`, and libvips needs ImageMagick). Dropped
  from v1; upstream request drafted for ctt (`docs/ISSUES.md`).
- 2026-11-06: Compressed DDS and KTX2 inputs are rejected at upload completion. ctt 0.6.1
  cannot decode block-compressed inputs ("passthrough: input format ... does not match
  target"), even without mipmaps. Uncompressed textures still re-encode. Same approach as
  TGA: drop for now, ask ctt upstream. Alternative for later: decode with basisu
  `-unpack` first.
- 2026-11-06: ETC2 RGB A1 removed from the outputs; ctt 0.6.1 has no encoder for it.
  `flipY` is limited to sources libvips reads in the image (not EXR, Radiance, BMP, DDS,
  KTX2). Static WebP is not probed for frames (it has no `n-pages`); the sniffer reads
  WebP's VP8X animation flag instead, and GIF is always probed.
- 2026-11-06: The cubemap layout is an explicit option (`cross`, `strip`, `panorama`),
  never guessed from the aspect ratio.
- 2026-11-06: One error shape, built by services (`ApiError` in
  `server/services/errors.ts`), not Void's `withValidator` shape, which has no codes or
  allowed values. Routes call zod themselves and answer with `errorResponse`.
- 2026-11-06: Output rules live in one function, `resolveOutput`, rather than zod
  refinements, because most depend on the source's kind and dynamic range. zod checks
  shapes only (strict objects, so unknown fields such as `lzma` are rejected).
- 2026-11-06: `usage` picks the format whatever the container (color BC7, normal BC5,
  mask BC4, hdr BC6H). SPEC 3.4 had suggested "ASTC 4x4 or ETC2 RGBA" for KTX2 without
  deciding; one rule is easier to explain. Supercompression defaults to `none` for every
  tool, so basisu outputs are no longer zstd-compressed unless asked.
- 2026-11-06: Upload size cap 1 GiB, provisional. A file must also be copied into the
  sandbox (150 MiB proven in M0, 72 MB tested in M1a) and fit the time budget.
- 2026-11-06: Work-deciding reads (the part list at completion, the upload's status at
  submit) use raw D1 with `env.DB.withSession("first-primary")`, as Void's D1 guide says.
  Void's request `db` reads from a replica that may lag, and Void exposes no primary
  Drizzle session. Writes need nothing special.
- 2026-11-06: The M0 `jobs` table is dropped and recreated (migration with Void's
  `-- void:allow-destructive` pragma). It held only M0 test rows. drizzle-kit asks
  interactively about renamed columns, so the change was generated as two migrations:
  drop, then create.
- 2026-11-06: The M0 presets and the dev route (`convert.dev.ts`) are gone. Smoke cases
  live in `scripts/cases.ts` as job options, run by `smoke-image.ts` (plain Docker,
  through the real sniffer, resolver and router) and `smoke-convert.ts` (the real API).
- 2026-11-06: Local check: Node's `fetch` sending a large part that the Worker rejects
  before reading it waits until the request times out; curl gets the 400 in 0.24 s. The
  server answers correctly, so this is client and local proxy behaviour. Cancelling the
  unread body did not change it, so no workaround is in the code. Recheck on the deployed
  Worker.
- 2026-11-07: The large-rejected-part hang is local only. On the deployed Worker, Node's
  `fetch` sending a 64 MiB part to the wrong part number gets the 400 after 5.8 s (it
  finishes sending, then reads the answer). No code change needed.
- 2026-11-07: Local `.env` now holds the production `JWT_SECRET` (the maintainer's
  choice), so tokens minted locally work in production. Acceptable while the maintainer
  is the only user; M2 replaces the gate with API keys.
- 2026-11-07: Rotated `M0_PROBE_TOKEN` because the old value was lost. The new value is in
  local `.env` (gitignored) and was set with `void secret put` through stdin, so it never
  appeared in a command line or log.
- 2026-11-07: The cost check runs at the start of the job, not at submit (maintainer's
  choice). The Worker does not know an image's dimensions, and reading them for twelve
  formats in the Worker would mean twelve untrusted-input parsers there. A measuring step
  in the sandbox reads them instead (`vipsheader`, `jxlinfo`, and our header reader for
  BMP, EXR, Radiance, DDS and KTX2, which libvips blocks or cannot read). A job that
  cannot fit fails within seconds with advice. SPEC 8 updated.
- 2026-11-07: Encoding may plan for 10 of the job's 13 minutes; the rest is a fixed
  allowance for the sandbox start and file transfers. Simpler than estimating transfer
  time from file sizes; flagged in `cost.ts` as a tradeoff.
- 2026-11-07: Outputs are streamed with one R2 `put` through a `FixedLengthStream` sized
  by `sandbox.files.stat`, not a multipart upload. One `put` takes up to 5 GiB minus
  5 MiB, far above our outputs. Answers the SPEC 5.4 [?].
- 2026-11-07: The sweeper only fails stuck jobs (maintainer's choice); retention and
  expiry stay open. `running` over 20 minutes since the claim (a consumer runs 15 at
  most), `queued` over an hour since creation (retries give up after about 30 minutes).
  `created_at` for queued jobs, because a job handed back for lack of a sandbox gets a
  fresh `updated_at`.
- 2026-11-07: Queue retries raised to 30, 60 s apart, so "no sandbox free" waits about
  half an hour instead of dropping the message after three tries.
- 2026-11-07: `submitJob` now sends the queue message itself, so the HTTP route and the
  MCP tool share one call.
- 2026-11-07: MCP endpoint at `/api/mcp`, beside the HTTP API and behind the same gate.
  A new stateless SDK handler is built per request with the caller in a closure, rather
  than passing `authInfo`, which would need a made-up token object. Tools publish the
  real zod schemas so agents see every field. The SDK refuses schema mismatches itself
  with zod's issue text, not our error shape; our business-rule errors keep our shape.
  One shape everywhere would mean hiding the schemas from agents, which is worse.
- 2026-11-07: The three quality questions (cubemap face orientation, basisu HDR mip
  filtering, ctt edge padding) move to M2's golden corpus. Each needs image comparison,
  which is what the corpus is for.
- 2026-11-07: The `quality` mapping stays as it is. Production timings (SPEC 3.4) show
  every level fits for 8k inputs; only `high` ASTC HDR 4x4 is slow (about 10 s per
  megapixel), and the cost check now covers it.
- 2026-11-07: Local dev on Windows: `localhost:5173` did not reach the WSL dev server
  this session; the WSL address (`hostname -I` in WSL) did. npm 11.20 in WSL skips
  install scripts not listed in `allowScripts`, so after `npm ci` the `better-sqlite3`
  addon was built by hand (`npx node-gyp rebuild` in its folder). `package.json` is
  unchanged.
- 2026-11-07: Uncompressed formats measured on production (rgba32float 205 ms per megapixel,
  twice the bc1 figure `cost.ts` had assumed); the group now uses 230. The 4k and 8k bench
  inputs are in `scripts/fetch-fixtures.ts`.
- 2026-11-07: `allowScripts` added to `package.json` (maintainer's choice) for better-sqlite3,
  workerd and esbuild, pinned to the installed versions as `npm install-scripts approve`
  writes them. A clean `npm ci` in WSL (npm 11.20) now builds better-sqlite3 without the
  manual step. When one of these packages changes version, run `npm install-scripts ls`
  in WSL and approve the new version. Windows npm 11.12 ignores the field.
- 2026-11-07: Retention confirmed (maintainer): uploads 2 days, unfinished uploads 1 day,
  results 7 days. The periods live in `server/services/retention.ts`, the one place to
  change them; `scripts/r2-lifecycle.ts` generates `infra/r2/*.json` from it, and
  `test/retention.test.ts` fails while the files are stale. The generated rules equal the
  ones applied in M0, so the buckets needed no change. A TypeScript constant rather than
  an environment variable: the R2 rules are applied by hand per bucket anyway, so a value
  that differed per deployment would only make D1 and R2 disagree.
- 2026-11-07: The sweeper now also marks rows `expired` (maintainer's choice; supersedes
  "only fails stuck jobs" above): succeeded jobs by finish time, completed uploads by
  completion time, open uploads by creation time. Failed jobs are left alone, as they
  have no result. D1 may say `expired` up to a day before R2 actually deletes the bytes
  (R2 deletes within about 24 hours of the rule's age); erring that way is safer than
  pointing at a missing file.
- 2026-11-26: Dropped `Temporal` from the stack; we do not need it. Removed the stack rule
  and the `temporal` check in `/api/health`. Job timestamps stay in SQLite.
- 2026-12-09: void 1.12.2 and vite-plus 1.8.0 (Dependabot). The `vite` alias moves to
  vite-plus-core 8.3.8001, which vite-plus requires, and the Sandbox SDK and helper image
  move to 1.0.3, which void requires. The container image was not rebuilt at this change.

- 2026-12-09: Researched Cloudflare's image products and Resonite's asset variants
  (`docs/research/cloudflare-and-asset-variants.md`). The Operator accepted all ten
  recommendations in its section 8; the entries below record them. New milestones live in
  `docs/roadmap/v2.md`.
- 2026-12-09: A prepare step (resize, max size, power of two, swizzle, normal-map layout,
  cubemap face size) becomes its own milestone, M4, after the M2 safety items. It is the
  biggest gap found and needs no new dependency (libvips and ctt are in the image).
- 2026-12-09: Resizing HDR sources (EXR, Radiance) is rejected at first with a clear
  message. libvips cannot read EXR and blocks Radiance; choosing a ctt mip level is tested
  later and enabled only if it works.
- 2026-12-09: LZMA is built in M5 (`xz` is already in the image). Crunch follows only
  after the licence and fork check in SPEC 11. This replaces "only if users ask" for both.
- 2026-12-09: A "Resonite-like" preset is offered (M5), named so in UI copy, with a plain
  statement that Paparazzi cannot make Resonite variant files. Before it ships, the
  Operator tests by hand whether Resonite keeps BCn data and mipmaps from an imported DDS.
- 2026-12-09: The Cloudflare `images` binding is added in M6 for its free `.info()` and
  for previews, after checking that Void supports the binding. It is a new product on the
  bill; transformations cost $0.50 per 1,000 past 5,000 a month.
- 2026-12-09: Signed result links are built in our own Worker (HMAC, about 15 minutes,
  one result per link), not with Cloudflare Images signed URLs, which only cover images
  stored in Cloudflare Images.
- 2026-12-09: Several outputs per job are enabled in M5 together with presets. The API
  already takes `outputs: [...]`.
- 2026-12-09: Meshes are not planned now. Decide when users of the texture product ask.
  Paparazzi would never write MeshX.
- 2026-12-09: Video to flipbook through Cloudflare Media Transformations waits until its
  Workers binding leaves beta (after beta every binding call is billed).
- 2026-12-09: SPEC 1 non-goals now include: no web image delivery, no Resonite variant
  files, no shader work, and no general image editing beyond preparing textures. "No image
  editing" was a candidate; it is narrowed because M4 adds resize, pad and swizzle.
- 2026-12-09: The research found no Cloudflare MCP server with image-processing tools. The
  Cloudflare API MCP server can reach the stored-Images REST endpoints only, not
  transformations or bindings. Extending Paparazzi's own MCP is the opening.
- 2026-12-09: Merged the unpushed 2026-11-07 retention work with the void 1.12.2 upgrade.
  The `allowScripts` pins moved to the versions now in the lock file (better-sqlite3
  13.2.0, workerd 1.20261123.1; the esbuild versions are unchanged). Checked on Windows
  with npm 11.21.3, not in WSL. The merged code passed check, test and build, but was not
  run locally or deployed.
- 2026-12-10: Version policy: caret ranges plus the lockfile; exact pins only for holds
  recorded here. save-exact removed.
- 2026-12-10: Hold: @cloudflare/sandbox exact, same version as the sandbox-shim image in
  container/Dockerfile.
- 2026-12-10: `npm audit fix` applied without `--force` (void 1.14.0, miniflare, workerd,
  ws), clearing the six high findings. The five moderate ones are one esbuild advisory
  under `drizzle-kit`; npm's only offered fix downgrades void to 0.1.6.
- 2026-12-10: Verified the retention branch locally in WSL on a rebuilt image: 25 image
  cases, 25 HTTP smoke cases, MCP smoke, and expiry through the cron. Deployment dates
  are in `CHANGELOG.md`.
- 2026-12-10: M2 is split like M1 was: ownership checks, the concurrency cap and
  sandbox seconds first (no new dependency, still behind the HS256 JWT gate with
  `sub` as the owner); API keys, MCP OAuth and the golden corpus in later sessions.
  Decided by the maintainer with the dispatch.
- 2026-12-10: Ownership checks live in one new module, `server/services/ownership.ts`,
  so HTTP routes and MCP tools cannot drift: both call the same functions with the
  caller's `sub`. A missing row and another owner's row are answered by the same code
  path with the same 404, so IDs reveal nothing about other owners. The queries are raw
  SQL on the primary session (the pattern primary.ts already used for work-deciding
  reads) and take the session as a parameter; that is what makes them testable:
  `test/ownership.test.ts` runs the committed migrations on `node:sqlite` (a Node
  built-in, nothing added to package.json) and exercises the real statements.
  Owned reads also stop reading the replica, so a job or upload answers on the first
  poll after submit/complete instead of 404ing until the replica catches up.
- 2026-12-10: The per-owner cap counts jobs `queued` or `running`: queued jobs reserve
  the owner a place in the queue, running ones hold a whole sandbox. Enforced by a
  conditional INSERT (`INSERT ... SELECT ... WHERE (SELECT COUNT(*)) < cap`), the same
  one-statement idea as the state machine's conditional UPDATEs, so two submits racing
  cannot both get under it; D1 serializes writes. Configurable per deployment as
  `MAX_CONCURRENT_JOBS_PER_OWNER` (env.ts, `void secret put`), default 3, chosen as
  enough to pipeline a few conversions while one owner cannot fill the queue. Refusal
  is `conflict` (409) through the shared ApiError shape, so HTTP and MCP answer alike.
- 2026-12-10: Sandbox seconds per job (SPEC 9) are measured in `convert.ts` from the
  first file operation (which is what starts the sandbox; `getSandbox()` starts
  nothing) to the finished `destroy()`, stored as a fractional REAL in the new
  `jobs.sandbox_seconds` column (migration 20261210235135) and written for both
  succeeded and failed jobs by `finishJob`. That window is what Cloudflare bills memory
  and disk for, which is what M3's quotas need; per-step encoder milliseconds were
  already kept in `steps`. Jobs the sweeper fails record nothing, and a job handed
  back for lack of capacity records only the attempt that finally ran.
- 2026-12-10: PR #7 review follow-ups. (1) A failed queue send now marks the `queued` row
  `failed` before rethrowing, so the owner's cap slot frees immediately rather than waiting
  up to 65 minutes for the sweeper. The WHERE is conditional (`status = 'queued'`): if the
  job was claimed in the gap, the consumer finishes it. (2) `getJob` renamed to
  `getJobForConsumer` so misuse is obvious in review; a static test fails if any route or
  MCP file imports the unchecked getter, and a behavioral test exercises the same
  `getOwnedJob` path the routes use to verify a foreign owner gets the same 404 as a
  missing row. (3) `finishJob` split into a Drizzle wrapper and `finishJobOn` (in
  ownership.ts, alongside the other testable queries); the sandbox-seconds test now runs
  `finishJobOn` against an in-memory SQLite instead of writing the column directly.
  (4) The sweeper now records `max(0, unixepoch() - updated_at)` as `sandbox_seconds` for
  stuck `running` jobs, and `releaseJob` accepts an optional `sandboxSeconds` that is
  accumulated on the row with `coalesce(sandbox_seconds, 0) + ?`; `convert.ts` attaches
  the elapsed window to a `UsageLimit` via a non-enumerable symbol when the sandbox was
  alive before the limit hit, so `run-job.ts` can hand it to `releaseJob`. (5) The cap
  uses a custom `positiveInteger()` Standard Schema v1 validator in env.ts (Void's
  `number()` accepts 0, negatives and fractions); the type does not propagate through
  `defineEnv` so `jobs.ts` casts the read to `number` (safe: the validator rejects other
  shapes at startup).
- 2026-12-10: Golden corpus compares texture data, not whole files and not decoded
  pixels. Tolerance is zero: every mip level must be byte-identical after removing zstd or
  zlib, and the loader-visible header facts must match. Left out: the writer's name and
  version, DDS reserved words, file layout and the compressed bytes. Why: nothing in the
  image decodes most of our formats (basisu reads BC1 to BC7 DDS and its own HDR files,
  not BC6H DDS, ETC or ctt's KTX2), identical blocks guarantee identical pixels, and
  outputs were identical across repeated runs, one CPU against all, and (M0) the SSE
  build and Cloudflare. The cost: an upgrade that picks other blocks with the same look
  also fails. Then look at the outputs in `test/fixtures/work/golden/`, judge the change,
  and accept it with `--update` in the same commit as the upgrade, saying why. Add a
  numeric tolerance only if a real upgrade shows one is needed.
- 2026-12-10: Corpus inputs are committed (about 250 KB, all made by
  `scripts/golden-inputs.ts`), so a codec upgrade cannot change an input. The AVIF input
  was written once with a throwaway image that adds libheif's AV1 encoder.
- 2026-12-10: The corpus runs by hand with Docker, like the smoke scripts, not in CI.
- 2026-12-10: Fixed a bug the corpus found: the cubemap splitter used `slice()` on a Node
  Buffer, which is a view, so small cubemaps (cube.dds under 32 KiB) kept cube headers
  on their faces and basisu rejected them.
- 2026-12-11: Auth is Bouncer, stage P1 of `docs/research/auth-with-bouncer.md`, behind
  one `requireCaller(permission?)` in `server/auth.ts`. Two modes, selected by env alone
  (no `AUTH_MODE` knob; unsetting `BOUNCER_AUTH_URL` is the switch): Bouncer mode when
  `BOUNCER_AUTH_URL` and `BOUNCER_APP_URL` are both set, token mode (the M1 gate, kept
  whole) otherwise. The plan's section 7 recommended an `AUTH_MODE=token` override too;
  dropped as a second way to say "unset the URL", and the plan's B1/B7 assumptions are
  superseded: `@kiffcollective/bouncer-core` and `@kiffcollective/bouncer-kit` 0.1.0 are
  on npm (so 10.5's vendored tarballs are not needed, pinned exactly: pre-1.0.0 minors
  may break and the kit itself pins core), and permissions arrive as per-product
  manifests (Bouncer PR #20, D49/D53), not as entries in core's catalog.
- 2026-12-11: Owner = `principal.id` in Bouncer mode (plan 10.7 A), still `sub` in
  token mode; `caller` stays a plain string so the ownership worker's interface is
  unchanged. `principal.orgId` is stored on every upload and job in a nullable
  `org_id` column (migration 20261211032341) because Bouncer's billing subject is the
  organization (M3); no data migration, since rows live at most 7 days.
- 2026-12-11: The gate's error mapping (plan section 3) adds two codes:
  `forbidden` 403 (valid caller, missing permission) and `auth_unavailable` 503 (auth
  server unreachable; fail closed, never access). The kit's `rate_limited` also maps to
  503 `auth_unavailable` with a message naming rate limiting: the credential is valid
  and the caller should retry, and Paparazzi has no 429 code — flagged rather than
  silently adding a third; a `rate_limited` code with 429 and `Retry-After` is a small
  later change if the Operator wants it. `origin_not_allowed` (the kit's CSRF refusal)
  maps to `forbidden`.
- 2026-12-11: Every route names its permission — `textures:convert` for uploads and
  jobs, `textures:read` for formats, own jobs and results — from
  `bouncer.permissions.json`. The MCP route is the one exception at the route level:
  it authenticates but checks no permission there, and each tool guards its own through
  the same `callerCan`, so a read-only key can still call `list_formats`,
  `get_job_status` and `get_result` over MCP. HTTP and MCP therefore answer a
  read-only key identically, which is the repo's no-drift rule (SPEC 9).
- 2026-12-11: Paparazzi keeps its own copy of its permission manifest,
  `bouncer.permissions.json` at the repo root, per Bouncer D49 ("kept in each product's
  repo"); the auth server deployment loads reviewed copies, and Bouncer `main` already
  ships the matching `apps/auth-server/permissions/paparazzi.json` (PR #20, D53).
  Future permission changes go this repo first, then a reviewed copy PR into Bouncer
  (TODO). The two permissions and the owner/admin/member grants are exactly the plan's
  10.4 recommendation A.
- 2026-12-10: Permission strings are named constants (`TEXTURES_READ`,
  `TEXTURES_CONVERT` in `server/permissions.ts`), not inline literals, so every route,
  the MCP tool guards, and the auth wiring test reference the same source of truth.
  Test fixture data (principal/entitlements arrays) retains string literals as test
  inputs; only actual permission check calls use constants.

- 2026-12-11: Security review fixes on the P1 branch. (1) Token mode now runs only when
  both Bouncer URLs are unset; exactly one of `BOUNCER_AUTH_URL` / `BOUNCER_APP_URL`
  set answers 503 `auth_unavailable` (superseding the `not_configured` the auth-URL-only
  half used to get), because the dangerous half — `BOUNCER_APP_URL` set without
  `BOUNCER_AUTH_URL` — silently ran token mode, where any leaked `JWT_SECRET` token
  grants everything while the operator believes Bouncer keys are required. (2)
  `callerCan` takes the authenticated mode as an explicit argument (`AuthMode` on the
  context, threaded to the MCP tools): `principal === null` no longer _means_ token
  mode, so a null principal in Bouncer mode is refused instead of granting all. Tests
  pin both halves of the half-switched env, the Bouncer-mode null refusal, a
  wrong-issuer token, and an HS256 algorithm-confusion token signed with the JWKS's
  public key (jose refuses: an asymmetric JWK is not an HMAC secret and its pinned
  `alg` must match). The README's deploy section now says to remove `JWT_SECRET` from
  production when switching to Bouncer mode.

- 2026-12-11: MCP OAuth, stage P2. The protected resource metadata (RFC 9728) is
  served at the root well-known path only, `/.well-known/oauth-protected-resource`,
  per plan 10.3 A: the resource identifier is the app's origin, and the root path is
  the one RFC 9728 §3 derives from that identifier. The path-insertion form
  `/.well-known/oauth-protected-resource/api/mcp` is deliberately not served: that
  URL is derived from a resource identifier ending in `/api/mcp`, an audience the kit
  refuses, and a document there claiming the origin audience would fail RFC 9728
  §3.3's identity check for any client that probed it. Spec-compliant clients take
  the URL from the `WWW-Authenticate` header (preferred over probing) and fall back
  to probing the path form then the root, so the root alone serves both. VERIFY with
  a real client in P5 (plan 10.3's own VERIFY item). `BOUNCER_APP_URL` is normalized
  once (trailing slashes stripped) where the env is read, so the kit's audience, the
  document's `resource` and the `resource_metadata` URL are always one string — a
  client that follows the document cannot request a token the kit would refuse.
- 2026-12-11: `/api/mcp` requires one of the two Paparazzi permissions at the route
  (`requireMcpCaller` in `server/auth.ts`), answering 403 with `WWW-Authenticate:
  Bearer error="insufficient_scope", scope="textures:read textures:convert",
  resource_metadata="…"` — the MCP spec's step-up signal, and the only honest
  referent for the plan's "403 for missing scope": without a route-level check the
  route's only 403 was the kit's CSRF refusal, which is not a scope problem, and a
  mislabelled challenge would send clients to request scopes that cannot fix it. This
  supersedes P1's "a key with no Paparazzi permission can still initialize": such a
  caller can use no tool, so one refusal beats six. The P1 property that matters is
  kept whole — a read-only key passes the route check (it holds `textures:read`) and
  still calls the read tools; per-tool narrowing stays a tool error carrying the HTTP
  error JSON. The 401 challenges name `error="invalid_token"` only when an
  Authorization header actually arrived (RFC 6750 §3 leaves requests without any
  credential a plain challenge); a failed session cookie is the one case so labelled,
  accepted because MCP clients are Bearer senders by spec.
- 2026-12-11: Token mode has no OAuth face, and neither does a half-switched
  deployment. The metadata route answers 404 `not_found` in token mode (there is no
  authorization server to name, and MCP requires `authorization_servers` to name at
  least one — a document without it would send clients into a dead end), and
  token-mode 401s carry no `WWW-Authenticate`. With exactly one Bouncer URL set the
  metadata route answers the gate's 503 `auth_unavailable`, so a half-set deployment
  never advertises an OAuth flow it cannot complete. The route is public and offline:
  the document is built from the env alone and never calls the auth server
  (`test/mcp-oauth.test.ts` fails the test if it does).

- 2026-12-10: Stage P4, the smoke scripts. `smoke-mcp-oauth.ts` drives Bouncer's pages
  by their form posts and takes the signed query from each redirect URL, so it needs no
  page-data parser and no new dependency. It, `local-key.ts` and their shared
  `local-bouncer.ts` write accounts, clients and keys, so they refuse any host that is
  not loopback. `smoke-convert.ts` and `smoke-mcp.ts` read `PAPARAZZI_API_KEY` first and
  still fall back to token mode (plan 10.8 A). All passed against Bouncer `main`
  `18ad279` with both dev servers in WSL, including the trailing-slash `resource`; no
  Paparazzi bug showed up.
- 2026-12-10: Go-live step 6 added `paparazzi.kiff.website` as a custom domain.
  `void domain add` wrote the route to `void.lock.json` but not to `void.config.ts`, so
  it is listed there by hand; without it a later deploy would remove the domain.
- 2026-12-10: MCP tools return signed links, signed by the Worker, not R2 presigned
  URLs (SPEC 7.2). Found in production: an OAuth MCP client does not share its token
  with its shell, so it could not move files. R2 presigned URLs would need the S3 key
  pair and `aws4fetch`, put the account ID in URLs, and go around the Worker, which
  stores part etags in D1, refuses parts for closed uploads and sets the download
  headers (`nosniff`, attachment). Our own HMAC keeps all of that and uses only
  WebCrypto. The cost is that bytes still pass through the Worker, as before.
- 2026-12-10: A signed link is checked for permission and ownership when issued, not
  when used, and is not stored. Asking Bouncer again on use is not possible without a
  credential, and a table of live links would be state to keep for a 15-minute window.
  So a revoked key's links last up to 15 minutes; changing `LINK_SIGNING_SECRET` ends
  them all. The secret is separate from `JWT_SECRET`, which Bouncer mode removes.
- 2026-12-10: Owner decision: Workers Logs stay off unless someone opts in.
  `void.config.ts` has no `observability` block, not even `enabled: false`, which would
  override a dashboard opt-in on every deploy. Anyone opting in must set
  `observability: { enabled: true, redact_query_string: true }` together, because
  invocation logs record request URLs and those carry link signatures. The hex
  signature is only an extra: Cloudflare documents URL redaction of long hex runs for
  Tail Workers, not for `wrangler tail` or stored logs.
- 2026-12-10: Upload commands only name a file made of harmless ASCII characters,
  otherwise a stand-in the client copies its file to. Quoting each shell separately
  would need the server to know the shell, and a wrong guess runs the file name.
- 2026-12-11: Owner decision: what is made with an organization credential belongs to
  the organization, personal files stay per user, and the running-job limit counts per
  organization (SPEC 9). It replaces plan 10.7 A's "private per `principal.id`" for rows
  with an `org_id`, and fixes the cap an organization could multiply by making keys.
  Existing rows need no migration or backfill, because `org_id` already says what each
  one is: null rows stay personal; rows with an organization, whether `owner` is a user
  id or a key id, now belong to it (so members see each other's, and a replaced
  organization key no longer strands its jobs). Rows with no `org_id` written under an
  organization key before the column existed stay reachable by that key id only, until
  retention removes them. `owner` is still stored: it says who made the row and signs its
  links. The sweeper and retention act on rows whoever owns them, so they are unchanged.
  An OAuth access token carries its organization as a claim, so a removed member's token
  still names it until the token expires (15 minutes).
- 2026-12-11: Signed links already issued when membership is lost keep working until
  they expire (15 minutes at most). This is the one place the rule above is not met:
  a link request has no credential, and Bouncer answers only about the credential sent
  to it. The alternatives were no signed links for organization rows (which would stop
  OAuth MCP clients, nearly all of them in an organization, from moving files) or a
  membership lookup Bouncer does not have. Changing `LINK_SIGNING_SECRET` ends every
  link at once.
- 2026-12-11: BC outputs with a side that is not a multiple of 4 get a warning, not
  padding or resizing, because some engines (Direct3D 11) reject them. The size is only
  known inside the job (the Worker has no image dimensions at submit), so the submit
  response cannot carry it. The warning is read from the written file's header, so a
  cubemap reports its face size. It is stored in the job's `notes` with a `Warning: `
  prefix and split into `warnings` in the view, which needs no database migration.
- 2026-12-11: The golden corpus runs weekly and on demand in GitHub Actions
  (`golden-corpus.yml`), not on every push: it builds the converter image first.
- 2026-12-11: The golden corpus keeps zero tolerance and records exact per-CPU variants.
  The first GitHub run (AMD EPYC 7763, AVX2) failed 16 ctt cases (12 BC7, four 16-bit or
  float) that pass on the maintainer's Zen 5 (AVX-512). Cause: ctt picks SIMD code at run
  time (fearless_simd levels and the ISPC kernels' sse2/sse4/avx2/avx512skx versions), with
  no override. Same binaries, packages and tool versions on both, and two runner runs were
  byte-identical, so it is neither nondeterminism nor image drift. Differences: BC7 at most
  5 of 255 steps, 16-bit unorm 1 step, half float 1 ULP, float 8 ULP. A pixel tolerance that
  wide would pass ctt 0.5.0's changes to the same 16-bit and float cases (1 step, 1 ULP), so
  instead a manifest entry may list `variants`: texture digests another CPU produced from
  the same tools, accepted only by exact match, never for a changed header.
  `--add-variant` (also the workflow's `add_variant` input, which uploads the manifest)
  records them; `--update` drops them, so record them again after accepting an upgrade.
  The CPU variant here was recorded on GitHub's AMD EPYC 7763; an EPYC 9V45 (AVX-512)
  matched the golden data with no variant. Measurements and the
  rejected options (tolerance, pinning the SIMD level): `docs/research/golden-cpu-dispatch.md`.
- 2026-12-11: `BOUNCER_APP_URL` must be a bare http(s) origin (one trailing slash is
  stripped). A path, query, fragment or credentials answers 503 `auth_unavailable` on
  the gate and the metadata route, naming the setting but not its value: a path or query
  would build a `resource_metadata` URL that no route serves. This replaces the earlier
  stripping of any number of trailing slashes.
- 2026-12-11: M2 is complete (MCP OAuth stage P5 done, production on Bouncer auth and signed links). Basis Universal outputs stay parked until users ask for them.
- 2026-12-11: LZMA is a plain `.lzma` from `xz --format=lzma` at preset 6, described only
  as a compressed binary; no Resonite promise. Crunch stays deferred, wanted later as an
  opt-in for Unity users (DXT or ETC only, disk and download size only, CPU decompress at
  load, slow and lossy). The images binding is used: Void 1.14.0 accepted
  `cloudflare.images` in a scratch test, locally and deployed, though its docs omit it.
  Details: `docs/research/lzma-crunch-and-images-binding.md`.
- 2026-12-11: M4 slice 1, resize and power of two. Done by `vips thumbnail` (with
  `--size force` and a size we compute, so the result is exact; `--crop centre` for
  `cover`), `--no-rotate` so EXIF is handled as it is without a resize, and `--linear`
  unless the output is read as linear. Sources are the `flipY` set; EXR and Radiance get
  the message from 2026-12-09, and BMP, DDS and KTX2 are refused as for `flipY`.
- 2026-12-11: Field names are flat: `maxSize`, `width`, `height`, `fit`, `powerOfTwo`
  and `powerOfTwoMethod` (`stretch` default, `pad`). Defaults are filled in only when a
  field is asked for, so a job without them stores the same output as before and the
  golden corpus is untouched. `maxSize` never enlarges; `width` and `height` may, and
  `contain` keeps the shape, so one side can end up smaller than the box. Power of two
  rounds after the resize, ties go up, and `pad` fills with transparent black (black
  without alpha) and shrinks only what does not fit.
- 2026-12-11: Limits in `server/services/constants.ts`: 16384 per side and 8192 x 8192
  pixels per image. A box over the pixel limit is refused at submit. Anything that
  depends on the input (`maxSize`, power of two) is checked in the job, right after the
  measuring step and before the first resize, together with the cost check, which now
  reads the prepared size. A one-pixel input can therefore be enlarged to at most 64
  megapixels, and its cost is checked at that size. No separate limit on the enlarging
  ratio; the pixel limit and the cost check cover it.
- 2026-12-11: A cubemap source may use `maxSize` only. A box or power of two would
  change the panorama's 2:1 shape or add padding that the projection would read as sky.
  Tradeoff: simple rule over a cleverer one; relax it with `cubemapFaceSize` in slice 2
  if needed.
- 2026-12-11: Tradeoff, flagged: `cover` or a box followed by `powerOfTwo` resamples the
  image twice (two thumbnails), which softens it slightly. One pass would need the
  combined geometry in one command; kept two simple steps. Unverified: the new vips steps
  were not run in the converter image in this slice (no Docker was started); see TODO.
- 2026-12-11: M4 slice 1 review fixes. (1) A job that resizes also has a source limit,
  `MAX_SOURCE_PIXELS` (4 x the target limit, over all frames), checked right after
  measuring and before any decode, and the cost check adds decode and resize time from the
  source's pixels. That rate (60 ms per megapixel) is a guess, not a measurement, set high
  on purpose; measure it in the first M4 smoke run. Jobs without resize options are
  unchanged. (2) Cross and strip cubemaps refuse `maxSize`; only a panorama may use it.
  Rounding to a layout-specific multiple was not chosen: simpler, and a caller can resize
  the source first. (3) The submit-time size check for `fill` and `cover` now applies the
  power-of-two rounding; `contain` depends on the input and stays a job-time check.
  (4) Sides under 1 fail with a clear message in `parseImageSize`, `preparedSize` and
  `roundToPowerOfTwo`. (5) A resize option on an EXR or Radiance source gets the HDR
  message before any format rule. (6) The golden script and smoke-image pass the measured
  size to `planSteps`. (7) The cover and fill smoke cases use a generated 512x256 ramp, and
  smoke-image checks an edge pixel to tell a crop from a stretch.
- 2026-12-11: M4 slice 1 local checks, converter image, Ryzen 7 9800X3D. All 14 prepare
  smoke cases pass with the expected sizes; `png-box-cover` first failed only because the
  test range was wrong (the centre crop of a 512x256 ramp starts at source x 64, grey 32,
  not 64; range now 24 to 45; fill reads near 0). The golden corpus matched: 90 cases, 0
  differences, on the same CPU kind as the recorded goldens (no variant needed). Behaviour
  checked by hand: `--linear` shrinks a 1-pixel black and white checker to grey 188, without
  it 128; `--no-rotate` keeps a 512x256 JPEG with EXIF orientation 6 at 100x50 where the
  default turns it to 50x100; `--size force` gives exactly the size asked, enlarging too;
  `embed --extend black` gives 0 0 0 0 outside an RGBA image and 0 0 0 outside an RGB one.
- 2026-12-11: Measured decode plus resize time, same machine, to 1024x1024: PNG 4 MP 86 to
  90 ms per megapixel, PNG 17 MP 71, PNG 67 MP 48, WebP 17 MP 18, AVIF 1 MP (fox) 310 to
  390 (including two process start-ups), enlarging 512 to 8192 about 58 per output
  megapixel, embed onto 8192x8192 about 1 s. `DECODE_RESIZE_MS_PER_MEGAPIXEL` is now 800:
  the highest figure (310) times 2.5 for slower production CPUs, rounded up. The source
  limit then adds at most about 215 s to a job. The time to enlarge a tiny source is not
  counted (about 4 s at the pixel limit here, about 10 s in production); the pixel limit
  bounds it. No large AVIF could be made here (the image has no AV1 encoder), so the AVIF
  figure rests on one 1 MP file. Production figures are still to be measured.
- 2026-12-11: M4 slice 2 (swizzle, normalLayout, cubemapFaceSize). `swizzle` is a strict
  four-character string from `rgba01` (zod regex, so nothing else reaches ctt's argument
  array). It is ctt formats only; basisu has no swizzle here and the request is refused.
- 2026-12-11: Measured in the converter image: ctt with `--swizzle` on an RGB PNG divides
  the colour by a swizzled-in alpha (`0ggr` gave 0,255,255,129 from 128,129,242), because
  it converts alpha modes in float. `--input-alpha opaque` writes the channels exactly as
  asked (0,129,129,129), so every swizzle sends it, and `alpha` cannot be combined with a
  swizzle. Tradeoff, flagged: a source that has real alpha is also read as opaque when it
  is swizzled, so its colour is not premultiplied for mipmapping; the KTX2 alpha flag of a
  swizzled output reads "opaque". Unverified in a real engine.
- 2026-12-11: `normalLayout: "bc3nm"` is built with ctt's swizzle `0ggr` (red 0, green,
  blue = green, alpha = red), not with the libvips prepare step: ctt does it in the encode
  pass with no extra file and works for any source and with maxSize. It picks `bc3` and
  `linear`; another format is refused. `rg` is the old behaviour and adds nothing. The smoke
  case `normal-swizzle-0ggr-rgba8-dds` reads the texels back and matches the source;
  the BC3 files themselves were not decoded (no decoder in the image).
- 2026-12-11: `cubemapFaceSize` is limited to 3344, the largest edge where six faces stay
  within `MAX_TARGET_PIXELS`. The cost check uses six faces of that size when it is set,
  because the output is what is encoded; the source-size limit and the decode and resize cost
  of slice 1 are unchanged. It is refused without a panorama cubemap (ctt allows it only
  with `--cubemap-layout equirectangular`).
- 2026-12-11: HDR resize by choosing a ctt mip level: tested, does not work, stays
  rejected. On `sky_1k.exr`, `ctt --mipmap --mipmap-count 3 -f rgba16float` writes
  1024x512 as the base with two smaller levels after it; re-reading that DDS keeps the
  1024x512 base, and `--mipmap-count 1` or a BC6H encode again gives 1024x512. ctt has no
  option to start at a lower level, so only a new tool (a mip extractor) could do it, which
  is outside this milestone. basisu has `-resample`, but only for the ASTC HDR formats;
  not explored.
- 2026-12-11: M4 slice 2 local checks (Ryzen 7 9800X3D): all 48 smoke cases pass, including
  10 new ones; the golden corpus gives 90 cases, 0 differences with no variant. Not run on
  production.
- 2026-12-11: M4 slice 2 review fixes. (1) A panorama cubemap is decoded and projected
  whole, so it now has the source limit (`MAX_SOURCE_PIXELS`) and the decode cost whether
  or not it resizes. A 20000x20000 PNG with only `cubemapFaceSize` was costed at about 3 ms
  and accepted; it is refused. The checks moved into one function, `checkJobSize` in
  `cost.ts`, which convert.ts calls and the tests call directly. The target-size limit still
  applies only when a prepare option was given, so a large unresized panorama is not newly
  refused for its size. Panorama jobs now also pay the decode cost, so a few more large
  panoramas may be refused by the cost check than before. (2) The two tests that asserted
  the undercount were replaced with tests of `checkJobSize`. (3) ctt projects to six
  rgba32float faces before encoding, which the estimate missed. Both fixes were made: the
  projection is costed (230 ms per megapixel, the rgba32float figure) and the face cap is
  lowered so those faces stay within 512 MiB (16 bytes a pixel): `MAX_CUBEMAP_FACE_SIZE` is
  2364, not 3344. (4) `swizzle` is refused for formats that store fewer than four channels
  (BC4, BC5, BC6H, EAC, ETC1, ETC2 RGB, and the one to three channel uncompressed formats),
  because B and A would be dropped without a word. (5) The "every ctt source" test now says
  it tries PNG, JPEG and EXR; a DDS or KTX2 source with a swizzle fails at ctt for a
  compressed input (ISSUES, ctt draft, pre-existing) and is not tried.
- 2026-12-12: M4 is complete. The production smoke run passed 23 of 23 cases (13 for slice 1, 10 for slice 2) on version 138993ae.

- 2026-12-12: M5 is built in slices. Slice 1 is LZMA and presets; slice 2 is several outputs.
- 2026-12-12: `preset` is a field of an output spec, not of the job, so each output of a later
  multi-output job can name its own. It fills only fields left out and skips what cannot apply
  (a resize on EXR, zstd on a DDS), so naming a preset never adds a validation error.
- 2026-12-12: `unity` sets `flipY` for BC7 only, from Unity's importer reference, which says
  BC7 cannot be flipped on import. Flipping the other BC formats too would be undone by
  Unity's own flip; that part is our reading of the sentence and is untested (TODO).
- 2026-12-12: `web-ktx2` limits the longest side to 2048 and uses zstd, not zlib, because
  three.js reads zstd only. Its formats are the desktop BC ones; Basis is not offered.
- 2026-12-12: LZMA is costed from an upper bound of the texture's bytes (900 ms per MiB),
  not from the megapixels, because compression time follows bytes. The estimate ignores
  KTX2 supercompression, so it errs towards refusing.

- 2026-12-12: A panorama cubemap is costed and capped by the faces ctt makes (a quarter of
  the width when no size is given), not by its own pixels. A 65536x1 image passed the old
  check and needed about 24 GiB. Panoramas 9460 pixels wide or more are now refused without
  `cubemapFaceSize` or a smaller `maxSize`; EXR and Radiance ones cannot be resized.
- 2026-12-12: A preset with no `usage` named takes `hdr` for an HDR source.
- 2026-12-12: A job writes at most 4 files (`MAX_OUTPUTS`), from one input, in one sandbox,
  one after another, and fails as a whole. The estimates of all outputs are added up.
- 2026-12-12: The `web-ktx2` preset writes a second file, ASTC 4x4, for phones when the
  caller names no format (Operator agreed a phone format belongs in the preset). Two files
  rather than a changed default keeps the desktop result as it was. ASTC over ETC2 for
  quality; three.js reads both. Name a format to get one file.
- 2026-12-12: `jobs.results` holds every file's key and size; `output_key` and
  `output_bytes` still hold the first, so older rows need no change. Outputs after the
  first are numbered in their R2 key and file name. A signed download link covers the
  output number as well as the job.
- 2026-12-12: Several outputs do not raise the size limit: all of a job's files share the
  5 GiB that one file had, and their copy-out time (120 ms per MiB) is added to the cost
  estimate. One-output jobs are costed as before.
- 2026-12-12: The `web-ktx2` phone file never takes `compression: "lzma"`.
- 2026-12-13: M6 previews show the encoded texture where basisu can decode it, and the
  source image otherwise. The roadmap said to decode with ctt or basisu; tested in the
  image, ctt decodes no compressed texture, and basisu reads BC1 to BC5 and BC7 in DDS,
  ASTC in KTX2 and uncompressed RGBA8 DDS, not BC in KTX2, BC6H or ETC2, and writes HDR
  only as EXR, which libvips cannot read. Texture preview: BC1, BC2, BC3, BC4, BC5, BC7
  and rgba8unorm in DDS (over 2048 pixels only with mipmaps), and ASTC LDR in KTX2 up to
  2048 pixels without zlib. Source preview: everything else. Rejected: source only (simpler,
  never shows artifacts) and a new decoder in the image (full fidelity, new dependency).
- 2026-12-13: A DDS preview decodes one mip level, taken out by our own
  `container/tools/extract-dds-level.ts`. basisu decodes every level into every format it
  knows: about 8 s and 195 files for a 4096 BC7 texture on a desktop, too much for every job.
- 2026-12-13: Every job makes a preview of its first output, inside its own 60 s limit, and
  no preview error fails the job. It is resized by libvips, not the Images binding, so no
  transformations are billed. No new column: R2 custom metadata says what it shows.
- 2026-12-13: The images binding is used for `.info()` only. It reports no alpha or frame
  count, so those come from the first bytes where unambiguous and are left out otherwise;
  parsing whole headers in the Worker was not added (see 2026-11-07).
- 2026-12-13: `get_result` takes no `signed` flag: it already signs whenever a signing
  secret is set. Link expiry is now capped at the file's retention time, and reads check
  that time too, because the sweeper marks rows a few minutes late.
- 2026-12-13: ctt blacks out the colour of fully transparent pixels in any conversion or
  mipmap run. Before encoding, the encoder's input is now decoded to rgba32float and
  scanned; where it holds alpha 0, ctt encodes that copy with alpha 1e-20 instead. Mip
  filtering stays alpha-weighted, so transparent colour does not bleed into opaque edges,
  and an area with no other alpha gets the unweighted average. rgba32float outputs keep
  the 1e-20; every other format rounds it to 0. Other inputs are encoded from their own
  file, byte for byte as before. Premultiplied sources are left alone, and so are
  `alpha: "premultiplied"` and `alpha: "opaque"` outputs: ctt multiplies their colour by
  alpha, so black under alpha 0 is what they ask for.
- 2026-12-13: Outputs of a job that give the encoder the same pixels share one scan, and
  the float copies are deleted after the last output that reads them. The cost estimate
  counts each scan (400 ms per megapixel). A job scans at most `MAX_SCAN_PIXELS` (4 GiB
  of copies); an output past that is encoded without the scan and gets a warning, so that
  no job that converts today starts failing on disk space.
- 2026-12-13: An output that cannot hold alpha (bc1, the one to three channel formats,
  the basisu HDR formats) gets a warning when the source is not opaque. Not with
  `alpha: "opaque"` or a swizzle, where the caller has already said what alpha is for.
- 2026-12-13: The golden manifest was updated only for the cases this changed (42 cases
  made from color.png and its copies, which have pixels with alpha 0, plus 3 new ones).
  Their CPU variants were dropped and have to be recorded again. Not all of each change is
  the fix, because the float copy also changes how values are rounded on the way:
  `format-r16unorm` differs only by rounding (one value, by one step; its colour under
  alpha 0 was already kept). `format-rgba32float` has the colour restored under alpha 0,
  and also differs by rounding elsewhere (at most 0.0000008).
- 2026-12-13: `inspect_upload` stores what `.info()` answered next to the file in R2, so the
  whole file is read once per upload. A failed read is retried after an hour. Rejected: new
  D1 columns (a migration) and a per-caller rate limit (new machinery).
- 2026-12-13: Output 0 is encoded last, so its preview is the job's final work and cannot
  take time from another output. It is skipped when the elapsed time plus its estimate
  passes the cost check's limit. Rejected: counting it in the up-front estimate, which would
  refuse jobs that convert today or, used only to skip, miss a job that runs slower than
  estimated.
- 2026-12-13: An APNG is reported with its frame count, `mayBeAnimated` false and a note,
  because jobs convert PNG as a still image. APNG input to jobs was not added.
- 2026-12-13: bc4s and bc5s store a 0..1 source as -1..1. This changes their output:
  before, the value was stored as is, which a shader reading signed data got wrong. The
  remap uses the float copy of the alpha scan, so a job too large to scan is refused for
  these two formats instead of writing unremapped values.
- 2026-12-13: `bc6hsf` was checked with a second, hardware decoder and is really poor
  (draft in `docs/ISSUES.md`). Nothing in our arguments helps, so every job warns.
- 2026-12-13: At `high`, bc1, bc4 and bc5 use the AMD encoder (up to about 1 dB closer on
  photo, mask and normal test images, more on flat art and gradients). bc3 keeps Intel,
  because AMD was worse on several. Levels that still change nothing get a job warning.
- 2026-12-13: `vips thumbnail` blacks out colour under alpha 0. Our `thumbnail.ts` runs it,
  and only where the result is fully transparent and black takes the colour from a second,
  unweighted resize. Every other pixel is thumbnail's own, so no colour bleeds into them.
- 2026-12-13: Golden manifest: `format-bc4s` and `format-bc5s` changed (the remap), and
  `transparent-maxsize`, `transparent-stretch` and `signed-bc4s` are new. Other entries
  and their CPU variants are untouched.
- 2026-12-13: `colorSpace: "srgb"` is refused for bc4s and bc5s: they hold signed data,
  and gamma decoding the source before the remap would give values nobody asked for.
- 2026-12-13: Whether a source is already signed is decided from its visible pixels, not
  its type. Skipping every float source left unsigned-only float textures unremapped.
- 2026-12-13: `import/no-cycle` is on, and counts type-only imports (`ignoreTypes: false`),
  because a type cycle still means the files can only be read together. To break the one
  cycle, the output request shape went to `schema.ts`, the preset data to
  `preset-table.ts`, and the shared types to `types.ts`. `db/schema.ts` is exempt: Void's
  generated `void/db` types import it.
- 2026-12-13: Service files are grouped by flow (`server/services/README.md`). The request
  and plan files are in `plan/`, `constants.ts` is now `plan/limits.ts`, and lint refuses
  `void` imports there. Entries above keep the paths they were written with.
- 2026-12-13: `uploads/` and `results/` hold the files for taking a file in and giving one
  back.
- 2026-12-13: `jobs/`, `data/` and `probes/` complete the grouping; `run-job.ts` is now
  `jobs/run.ts` and `convert.ts` is `jobs/sandbox.ts`. The M0 probes are kept.
- 2026-12-13: The MCP tools are in `server/mcp/` (`mcp.ts` is now `tools.ts`) and the files
  facing a request in `server/edge/`. Lint keeps services from importing either, except
  `edge/buckets.ts`: `jobs/run.ts` uses it, and passing the buckets in would be a code change.
- 2026-12-13: `jobs/jobs.ts` is split into `submit.ts`, `lifecycle.ts` and `views.ts`, with no barrel file, so each import names the part it uses.
- 2026-12-13: `options.ts` is split into `plan/schema.ts` (request shapes and value lists)
  and `plan/resolve.ts` (the rules). The limits on uploads, parts, frames and job time
  moved into `plan/limits.ts`, so they are all in one place.
- 2026-12-14: vite-plus 1.10.0 and @modelcontextprotocol/server 2.5.0 (Dependabot). The `vite`
  alias and override move to vite-plus-core 8.4.2000, which vite-plus requires. Dependabot
  does not update the alias, so a vite-plus bump needs it changed by hand.
- 2026-12-16: The golden cases for `etc1` and `etc2_rgb` failed about one run in ten
  because ctt's Intel ETC1 kernel reads uninitialised stack memory (draft in
  `docs/ISSUES.md`; confirmed by a patched kernel build). The fix is inside ctt, so the
  corpus converts these cases up to 3 times and passes on the first known result; a
  real change differs every time and still fails. `--update` and `--add-variant` keep
  the most common of 5 runs, so a stray run is never recorded. Chosen over `--threads 1`
  in the corpus only (it would test a command production does not run) and over a
  decoded or tolerant comparison (DECISIONS 2026-12-10). The golden data is the correct
  output: the patched kernel writes it every time.
- 2026-12-16: Opt-in metrics use `@kiffcollective/metrics`, pinned to a commit. Product and
  ops events go to two datasets (`METRICS`, `METRICS_OPS`), both added only by a deployer:
  the committed config has none, and a test keeps it that way.
- 2026-12-16: `job_finished` is one data point per output, with the output's number, so
  every format is counted and `output = '0'` still counts jobs.
- 2026-12-16: HTTP or MCP travels on the queue message, not in a new column: only metrics
  want it. Jobs the sweeper fails therefore have no `via`.
- 2026-12-16: `queue_wait` is recorded when a job gets a sandbox, or when the sweeper gives
  up on a queued one, so hand-backs for lack of a sandbox count as waiting.
- 2026-12-16: `job_rejected_cost` covers refusals about encode time only, not size limits.
  A job with several outputs that is too slow together reports its highest quality.
- 2026-12-16: Fallow (3.58.0, run with `npx`, not a dependency) gates CI as a ratchet using
  committed baselines in `fallow-baselines/`: dead code, duplication and complexity fail
  only when new. Fallow has no Void plugin, so the Void entry points are listed in
  `.fallowrc.json`. Chosen over `fallow audit` (compares against a base ref and needs
  full history) because the baselines are visible in review. `dev-dependencies-in-production`
  is off: `void` is a framework dev dependency that `env.ts` imports. See `docs/FALLOW.md`.
- 2026-12-17: The root route is a landing page, a Svelte page (`pages/index.svelte`)
  rendered by the Worker on request, with no loader and no client state. It needed
  `svelte` 5.57.2 and `@void/svelte` 1.14.0 (exact pins, matching the installed `void`),
  already named in `docs/TECH_STACK.md`. It has its own plain CSS with the KIFF site's
  neutral tokens and a light and dark scheme; there is no UI kit in this repo and
  `docs/TECH_STACK.md` says to use none. Pages sit beside `routes/`, so `/api/*` and
  `/.well-known/*` are unchanged and the sign-in gate (`requireCaller`) still applies only
  inside the route handlers. There is no sign-in page: callers use keys or tokens.
- 2026-12-29: Deploys name their target: the `deploy` script passes `--platform cloudflare`
  and `void.config.ts` pins `cloudflare.account_id` to the value in `void.lock.json`. A
  fresh machine has no `.void/project.json`, and Void then defaults to a Void platform
  and asks for a login. `void.lock.json` stays committed. Self-hosters replace the account
  and delete the lock (README "Deploy").
- 2026-12-29: Merges to `main` deploy from GitHub Actions (`deploy.yml`). It calls
  `ci.yml` as a reusable workflow, so the checks run once and gate the deploy, and the
  only trigger is `push` to `main` because the repository is public. A separate
  `configured` job reads the token, since a job condition cannot, so the deploy job shows
  as skipped until the secret exists.
