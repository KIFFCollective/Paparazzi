# TODO

Open work. **[Agent]** items can be done by a coding agent; **[Operator]**
items need a person (accounts, money, legal, decisions).

## Before M0

- **[Operator] Start Docker Desktop.** Void needs it to build the converter image for
  `vp dev` and `void deploy`.
- **[Operator] Cloudflare account.** Confirm Workers Paid and Containers access.
- **[Operator] R2 API token** with Object Read & Write on `paparazzi-uploads` and
  `paparazzi-outputs`, for the R2 mount test in M0. Store with `void secret put`
  when asked; never commit it.

## Later

- **[Operator] Research: HEIC input.** Out of scope for now; AVIF is
  supported instead. Before adding it, check HEVC patent licensing for a
  commercial service, and whether Debian's libde265 decoder (already pulled
  in by `libheif1`) is acceptable. Then add a HEIC row to the routing table
  in `docs/SPEC.md` section 3.3 and remove the submit-time rejection.
- **[Operator] Pricing (milestone M3).** Design the pricing model, plans,
  quotas and retention per plan. Starting facts are in `docs/SPEC.md`
  section 12. Not started until the service works end to end.
- **[Agent] UUID v7 for job and upload IDs (M1).** M0 uses `crypto.randomUUID()`.
  Propose a package (ask first) or a small local implementation.
- **[Agent] Revisit JPEG XL through libvips.** JXL currently uses `djxl` because
  `VIPS_BLOCK_UNTRUSTED` blocks libvips's JXL loader (DECISIONS 2026-11-05). Check on
  each libvips upgrade whether the loader is trusted; if so, drop `libjxl-tools`.
