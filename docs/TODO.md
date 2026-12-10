# TODO

Open work. **[Agent]** items can be done by a coding agent; **[Operator]**
items need a person (accounts, money, legal, decisions).

## Before M0

- **[Operator] Start Docker Desktop.** Void needs it to build the converter image for
  `vp dev` and `void deploy`.
- **[Operator] Cloudflare account.** Confirm Workers Paid and Containers access.
- **[Operator] R2 API token: keep or revoke.** Created and stored as
  `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` on 2026-11-06, but the mount it was
  for is not possible through Void yet (SPEC 5.4). Nothing reads it. Either keep it for
  when Void supports mounts, or revoke it in the dashboard and delete both secrets.
- **[Operator] File the Void issues** drafted in `docs/ISSUES.md` (R2 provisioning,
  S3Mount support).

## Later

- **[Operator] Probe route: decide when to retire it.** `POST /api/m0/probe` is kept as a
  regression check on the deployed container (cpuinfo, cold start, 150 MiB round trip).
  Run it after deploys that touch the image or the sandbox code. When it stops being
  useful, remove `routes/api/m0/probe.ts`, `server/services/probes.ts`,
  `probe-checks.ts` and the `M0_PROBE_TOKEN` secret.

- **[Operator] Research: HEIC input.** Out of scope for now; AVIF is
  supported instead. Before adding it, check HEVC patent licensing for a
  commercial service, and whether Debian's libde265 decoder (already pulled
  in by `libheif1`) is acceptable. Then add a HEIC row to the routing table
  in `docs/SPEC.md` section 3.3 and remove the submit-time rejection.
- **[Operator] Pricing (milestone M3).** Design the pricing model, plans,
  quotas and retention per plan. Starting facts are in `docs/SPEC.md`
  section 12. Not started until the service works end to end.
- **[Agent] Check streaming of a large output on production** (deployed 2026-11-07; smoke
  and MCP smoke pass): `node --env-file=.env scripts/bench-production.ts <worker>
  brick_8k.png bc7,astc_4x4 normal` (about 90 MB outputs; fixture from Poly Haven,
  REFERENCES M1b).
- **[Agent] Add the 4k and 8k fixtures** (`sky_4k.exr`, `sky_8k.exr`, `brick_8k.png`) to
  `scripts/fetch-fixtures.ts`, so the bench runs are repeatable.
- **[Agent] Measure the uncompressed formats** (`rgba8unorm`, `rgba16float`) with
  `bench-production.ts`; `cost.ts` assumes they cost the same as bc1.
- **[Operator] WSL dev setup with npm 11.20:** decide whether to add `allowScripts` for
  `better-sqlite3`, `workerd` and `esbuild` to `package.json`, or keep building
  `better-sqlite3` by hand after `npm ci` (DECISIONS 2026-11-07).
- **[Operator] File the ctt issues** drafted in `docs/ISSUES.md` (TGA detection,
  decoding compressed inputs). When a ctt release fixes them, add TGA and compressed
  DDS/KTX2 back (sniff.ts, SPEC 3.1).
- **[Agent] Optional: decode compressed DDS/KTX2 with basisu `-unpack`** before ctt, if
  users ask before ctt can decode them.
- **[Operator] Retention periods (SPEC 11).** Still open; does not block M1.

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

## Later, continued

- **[Agent] Revisit JPEG XL through libvips.** JXL currently uses `djxl` because
  `VIPS_BLOCK_UNTRUSTED` blocks libvips's JXL loader (DECISIONS 2026-11-05). Check on
  each libvips upgrade whether the loader is trusted; if so, drop `libjxl-tools`.
