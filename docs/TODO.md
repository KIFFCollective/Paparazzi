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
- **[Operator] Deploy M1a.** Needs a production secret first: generate at least 32
  random bytes, keep a copy where you mint tokens, and run `void secret put JWT_SECRET`.
  The deploy applies the destructive migration that drops the M0 `jobs` table (M0 test
  rows only). The deploy also ships the image without `fuse3` and `s3fs`. Afterwards
  run the probe route and `PAPARAZZI_TOKEN=... node scripts/smoke-convert.ts <worker>`,
  and check that a large rejected part answers promptly (DECISIONS 2026-11-06).
- **[Operator] File the ctt issues** drafted in `docs/ISSUES.md` (TGA detection,
  decoding compressed inputs). When a ctt release fixes them, add TGA and compressed
  DDS/KTX2 back (sniff.ts, SPEC 3.1).
- **[Agent] Optional: decode compressed DDS/KTX2 with basisu `-unpack`** before ctt, if
  users ask before ctt can decode them.
- **[Operator] Retention periods (SPEC 11).** Still open; does not block M1.
- **[Agent] Revisit JPEG XL through libvips.** JXL currently uses `djxl` because
  `VIPS_BLOCK_UNTRUSTED` blocks libvips's JXL loader (DECISIONS 2026-11-05). Check on
  each libvips upgrade whether the loader is trusted; if so, drop `libjxl-tools`.
