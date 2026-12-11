# TODO

Open work. **[Agent]** items can be done by a coding agent; **[Operator]**
items need a person (accounts, money, legal, decisions).

## Now

- **[Operator] Set `LINK_SIGNING_SECRET` in production, then deploy** (README, Deploy).
  Until then OAuth MCP clients still cannot move files. After the deploy, run one
  conversion from a real OAuth client, and check in the dashboard that Workers Logs are
  off, or on with query string redaction (README).
- **[Operator] Bouncer P5 before the first production key** (research doc section 9):
  add Paparazzi to `AUTH_OAUTH_RESOURCES` on the auth server (B6, the `appid=origin`
  form from Bouncer PR #20), deploy Paparazzi with `BOUNCER_AUTH_URL` and
  `BOUNCER_APP_URL`, then connect a real MCP client and run one conversion with a key.
  Until then production keeps running token mode. Numbered steps: section 15 of
  `docs/research/auth-with-bouncer.md`.
  2026-12-10: steps 1 to 4 (Bouncer) and 6 (domain) are done. Next: step 5 (M4 token
  check), then step 7 with Docker running. Merge the step 6 config change first.
- **[Operator] Sync `bouncer.permissions.json` when permissions change** (D49): this
  repo's file is the source of truth; a change lands as a reviewed PR copying it into
  Bouncer's `apps/auth-server/permissions/` and a redeploy there. Bouncer `main`
  already carries the matching `paparazzi.json` (PR #20).
- **[Operator] Decide what `org_id` grants before billing (M3).** Bouncer mode stores
  the caller's organization on every upload and job, but nothing reads the column yet:
  ownership, caps and downloads are all per owner id. Before pricing bills
  organizations, decide whether an organization also gets shared visibility
  (org-wide jobs) or org-level caps, or stays a billing identifier only.
- **[Operator] Decide the job cap for organization keys.** An organization API key
  owns its jobs by key id (Bouncer's contract), so `MAX_CONCURRENT_JOBS_PER_OWNER` is
  per key today: an organization with several keys gets the cap times keys. Keep
  that, or count queued and running jobs per organization instead (an org-aware
  check beside the owner check).
- **[Operator] File the drafted issues** in `docs/ISSUES.md`: two for Void (R2 bucket
  provisioning, `S3Mount` support) and two for ctt (TGA detection, decoding compressed
  inputs). When a ctt release fixes them, add TGA and compressed DDS/KTX2 back
  (sniff.ts, SPEC 3.1).
- **[Operator] R2 API token: keep or revoke.** Created and stored as
  `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` on 2026-11-06, but the mount it was
  for is not possible through Void yet (SPEC 5.4). Nothing reads it. Either keep it for
  when Void supports mounts, or revoke it in the dashboard and delete both secrets.

- **[Operator] `mipFilter` does nothing for the basisu HDR formats** (ASTC HDR 4x4 and
  6x6, UASTC HDR 6x6; `docs/research/quality-probes.md`). Choose: reject it at submit
  with a clear message, or accept it and say so in the notes and `/api/formats`.
- **[Operator] `r8unorm` and `rg8unorm` fail in DDS from sRGB sources** (PNG, JPEG, ...):
  DDS has no sRGB version of them, so the job fails in ctt with "unsupported format:
  R8_SRGB is not supported in DDS". Choose: read the source as linear by default for
  these two, or reject at submit. `colorSpace: "linear"` and KTX2 avoid it today.
- **[Operator] Deploy to ship the cubemap splitter fix** (2026-12-10): until then small
  ASTC HDR cubemaps fail.

## Later

- **[Operator] Pin ctt's SIMD level?** Outputs differ slightly by CPU (AVX2 against
  AVX-512), also between Cloudflare hosts. Pinning needs a patched fearless_simd and the
  ISPC kernels built from source for one target, and changes encoder speed. Only worth it
  if byte-identical repeat conversions matter (`docs/research/golden-cpu-dispatch.md`).
- **[Agent] When the weekly golden run fails only on ctt texture data** (same tools, same
  headers), check the CPU it printed. If it is a CPU kind with no recorded variant, run the
  workflow by hand with `add_variant`, review the uploaded manifest and commit it. Any
  other failure is a real change.

- **[Operator] Probe route: decide when to retire it.** `POST /api/m0/probe` is kept as a
  regression check on the deployed container (cpuinfo, cold start, 150 MiB round trip).
  Run it after deploys that touch the image or the sandbox code. When it stops being
  useful, remove `routes/api/m0/probe.ts`, `server/services/probes.ts`,
  `probe-checks.ts` and the `M0_PROBE_TOKEN` secret.
- **[Operator] Pricing (milestone M3).** Design the pricing model, plans,
  quotas and retention per plan. Starting facts are in `docs/SPEC.md`
  section 12; sandbox seconds per job (M2) feed it. Note for quotas:
  `sandbox_seconds` may be NULL on queued/running jobs (not yet measured),
  and on very short retries (the queue handed the job back for lack of a
  sandbox and no file operation ran); treat NULL as zero, not as missing.
- **[Operator] Research: HEIC input.** Out of scope for now; AVIF is
  supported instead. Before adding it, check HEVC patent licensing for a
  commercial service, and whether Debian's libde265 decoder (already pulled
  in by `libheif1`) is acceptable. Then add a HEIC row to the routing table
  in `docs/SPEC.md` section 3.3 and remove the submit-time rejection.
- **[Agent] Watch the deploy image push.** "Cloudflare Container image push failed" with
  no detail on the first attempt of two of the three deploys on 2026-11-07; a retry
  worked each time. If it keeps happening, draft a Void issue in `docs/ISSUES.md`.
- **[Agent] Optional: decode compressed DDS/KTX2 with basisu `-unpack`** before ctt, if
  users ask before ctt can decode them.
- **[Agent] Revisit JPEG XL through libvips.** JXL currently uses `djxl` because
  `VIPS_BLOCK_UNTRUSTED` blocks libvips's JXL loader (DECISIONS 2026-11-05). Check on
  each libvips upgrade whether the loader is trusted; if so, drop `libjxl-tools`
  (keep `jxlinfo`, which the cost check's measuring step uses, or measure JXL another way).

## Asset pipeline (roadmap v2, from the 2026-12-09 research)

- **[Operator] Test DDS import in Resonite by hand** before the `resonite-like` preset
  ships (M5): does Resonite keep the BCn data and custom mipmaps of an imported DDS, or
  re-encode it? Do not post anything to Resonite or its wiki for this.
- **[Agent] Crunch licence and fork check** (SPEC 11) before M5 adds it: which fork
  (Unity's has ETC2), licence, maintenance, build. Ask before adding it to the image.
- **[Agent] Check Void support for the `images` binding** (and later `media`) in
  `node_modules/void/docs/` before M6.
- **[Agent] Check unverified items from the research report, section 9**, as each
  milestone needs them: Resonite's LZMA framing, the meaning of `HDRsRGB`, `LogLUV` and
  `RGBM`, licences of mesh tools (only if meshes are ever planned), basisu 3D ASTC.
- **[Agent] Measure Crunch speed** on `standard-4` with `bench-production.ts` and add it to
  `cost.ts` (M5).
- **[Operator] Watch for the Media Transformations binding leaving beta** (flipbooks wait
  on it).
