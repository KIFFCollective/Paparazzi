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

- **[Agent] Remove `fuse3` and `s3fs` from `container/Dockerfile`** if Void still has
  no mount support when M1 starts. They were only for SPEC 5.4 option A.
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
- **[Agent] UUID v7 for job and upload IDs (M1a).** The `uuid` package is approved
  (2026-11-06); add it with an exact pin and replace `crypto.randomUUID()`.
- **[Agent] Fix stale doc notes before M1a.** `void.config.ts` still says "VERIFY in M0"
  about bucket creation (answered: Void does not create them). SPEC 5.2's apt list
  omits `fuse3` and `s3fs` (moot once they are removed). SPEC 3.4's timings are local
  only and still say "tune in M0"; add the Cloudflare figure. SPEC 10's M1 and M2 lists
  were flattened by the formatter. `docs/ISSUES.md` opens with "None yet" above two
  drafts.
- **[Operator] Retention periods (SPEC 11).** Still open; does not block M1.
- **[Agent] Revisit JPEG XL through libvips.** JXL currently uses `djxl` because
  `VIPS_BLOCK_UNTRUSTED` blocks libvips's JXL loader (DECISIONS 2026-11-05). Check on
  each libvips upgrade whether the loader is trusted; if so, drop `libjxl-tools`.
