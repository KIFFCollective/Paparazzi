# TODO

Open work. **[Agent]** items can be done by a coding agent; **[Operator]**
items need a person (accounts, money, legal, decisions).

## Now

- **[Operator] Check in the dashboard that Workers Logs are off, or on with query string
  redaction** (README). Not yet confirmed; the 2026-12-11 deploy and OAuth conversion are done.
- **[Operator] Sync `bouncer.permissions.json` when permissions change** (D49): this
  repo's file is the source of truth; a change lands as a reviewed PR copying it into
  Bouncer's `apps/auth-server/permissions/` and a redeploy there. Bouncer `main`
  already carries the matching `paparazzi.json` (PR #20).
- **[Operator] Accept or close the signed link window for organizations.** A member
  removed from an organization keeps any link already issued for up to 15 minutes
  (DECISIONS 2026-12-11). Closing it needs a Bouncer call that answers "is user or key
  X in organization Y", or no signed links for organization rows.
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

- **[Operator] Turn metrics on for the KIFF deployment, if wanted** (README "Metrics"):
  enable Analytics Engine, add the two datasets to the deployed config without committing
  them to the default, set `KIFF_METRICS`, deploy.
- **[Operator] Verify metrics on that deploy.** No write to real Analytics Engine has been
  made. Check: the deploy accepts both datasets; `/api/health` has no `metrics` field; one
  HTTP job, one MCP job and one job refused for cost appear in the datasets; all three
  queries in `infra/analytics/` run; an event with no value reads as expected.

## Later

- **[Operator] Record CPU variants for `format-bc4s`, `format-bc5s`,
  `transparent-maxsize`, `transparent-stretch`, `signed-bc4s`, `signed-float-bc5s`,
  `resize-cmyk`, `resize-animation` and `quality-bc1-high`, `-bc4-high`, `-bc5-high`**
  by running the golden-corpus workflow with `add_variant`. Only the desktop CPU's data
  is recorded.
- **[Operator] File the `bc6hsf` draft** in `docs/ISSUES.md`.
- **[Operator] File the ETC1 draft** in `docs/ISSUES.md` (ctt's Intel ETC1 kernel reads
  uninitialised memory, so `etc1` and `etc2_rgb` outputs vary between runs). The golden
  corpus now converts those two cases more than once (DECISIONS 2026-12-16).
- **[Operator] Make production ETC1 output deterministic?** Until ctt is fixed, a user
  can get a few different blocks for the same input, and a block can be a little worse
  than it should be. Options: `--threads 1` for `etc1` and `etc2_rgb` (deterministic in
  60 of 60 local runs, but slower on a multi-core sandbox, so the cost figures need
  remeasuring), or route them to etcpak (`etcpak_etc2_rgb`, deterministic, but different
  output). Building the Intel kernels from source with the fix would change every Intel
  encoder's output and the CPU variants.
- **[Agent] `quality` does nothing for `etc1` and `etc2_rgb`.** ctt's Intel encoder uses
  the same settings at every level (measured 2026-12-16: `fast`, `basic` and `slow` give
  identical files). `server/services/plan/warnings.ts` and the catalog text say it
  "depends on the image", which was probably the nondeterminism. Add both to
  `ONE_QUALITY` and fix the catalog text.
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
  useful, remove `routes/api/m0/probe.ts`, `server/services/probes/probes.ts`,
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
- **[Operator] Production decode timing for sources above 4 MP with a resize.** Local timings
  are well below the 800 ms per megapixel in `DECODE_RESIZE_MS_PER_MEGAPIXEL` (`cost.ts`). Time
  such a source on production, then replace the constant with that figure; a large AVIF would
  help if one can be made. Texel readback for the rgba8 swizzle cases runs only locally; check
  it on production too.
- **[Agent] Crunch: deferred** (decided 2026-12-11). Licence and fork check is done
  (`docs/research/lzma-crunch-and-images-binding.md`). Later, as an opt-in for Unity
  users: ask the Operator to start Docker for a throwaway build trial of the Unity fork.
  Do not add it to the image before that.
- **[Agent] Images binding: re-run the `.info()` check after any Void upgrade** (the key
  is not in Void's docs), and test files near 20 MB and AVIF on production.
- **[Agent] Optional: texture previews for more outputs.** BC in KTX2 (the `web-ktx2`
  desktop file), BC6H, ETC and HDR show the source (SPEC 7.3).
- **[Agent] Check unverified items from the research report, section 9**, as each
  milestone needs them: Resonite's LZMA framing, the meaning of `HDRsRGB`, `LogLUV` and
  `RGBM`, licences of mesh tools (only if meshes are ever planned), basisu 3D ASTC.
  LZMA framing is no longer needed: the decision is a plain `.lzma` with no Resonite promise (`docs/research/lzma-crunch-and-images-binding.md` section 4.1).
- **LZMA on `standard-4`, measured 2026-12-12** (version bdfd9195, `xz -6`, BC7 DDS):

  | Texture             | ctt          | xz            | xz per MiB    |
  | ------------------- | ------------ | ------------- | ------------- |
  | 16 MiB (three runs) | 1.2 to 1.7 s | 8.6 to 10.3 s | 535 to 644 ms |
  | 21 MiB with mipmaps | 1.5 s        | 13.9 s        | 653 ms        |
  | 85 MiB with mipmaps | 8.1 s        | 55.1 s        | 646 ms        |

  `LZMA_MS_PER_MEBIBYTE` stays 900. Crunch speed waits until Crunch is revisited.

- **[Operator] Time previews on production.** M6 was deployed and smoke tested on 2026-12-14
  (API 59 of 59, and MCP). The preview estimate in `cost.ts` (`PREVIEW_BASE_MS`) is not
  from a production figure.
- **[Operator] Check the presets in the engines.** None was tried in Unity, Godot or a web
  loader. In particular: does a `unity` BC7 DDS import the right way up, and does Unity
  flip the other BC formats itself, as the preset assumes?
- **[Operator] Try the `web-ktx2` phone file on a real phone** (ASTC 4x4). Phones with no
  ASTC support would need an ETC2 file, which is not written.
- **[Operator] Watch for the Media Transformations binding leaving beta** (flipbooks wait
  on it).
