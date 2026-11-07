# TODO

Open work. **[Agent]** items can be done by a coding agent; **[Operator]**
items need a person (accounts, money, legal, decisions).

## Now

- **[Operator] Before M2: approve `@better-auth/api-key`** (TECH_STACK 8.2) and decide how
  keys are issued (by hand, or self-service sign-up). See `docs/roadmap/v1.md`, M2.
- **[Operator] File the drafted issues** in `docs/ISSUES.md`: two for Void (R2 bucket
  provisioning, `S3Mount` support) and two for ctt (TGA detection, decoding compressed
  inputs). When a ctt release fixes them, add TGA and compressed DDS/KTX2 back
  (sniff.ts, SPEC 3.1).
- **[Operator] R2 API token: keep or revoke.** Created and stored as
  `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` on 2026-11-06, but the mount it was
  for is not possible through Void yet (SPEC 5.4). Nothing reads it. Either keep it for
  when Void supports mounts, or revoke it in the dashboard and delete both secrets.

## Later

- **[Operator] Probe route: decide when to retire it.** `POST /api/m0/probe` is kept as a
  regression check on the deployed container (cpuinfo, cold start, 150 MiB round trip).
  Run it after deploys that touch the image or the sandbox code. When it stops being
  useful, remove `routes/api/m0/probe.ts`, `server/services/probes.ts`,
  `probe-checks.ts` and the `M0_PROBE_TOKEN` secret.
- **[Operator] Pricing (milestone M3).** Design the pricing model, plans,
  quotas and retention per plan. Starting facts are in `docs/SPEC.md`
  section 12; sandbox seconds per job (M2) feed it.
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
