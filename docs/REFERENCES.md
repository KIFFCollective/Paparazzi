# References

Sources behind `docs/SPEC.md`. Grouped by topic. "Read" dates are when the
page was checked; recheck anything older than a release cycle before
relying on it (TECH_STACK principle 7).

## Void (framework)

Version-matched docs ship in the package: `node_modules/void/docs/`
(Void 1.4.0, read 2026-11-05). Online: https://void.cloud/guide/

| Topic                       | File in `node_modules/void/docs/`         |
| --------------------------- | ----------------------------------------- |
| Sandboxes                   | `guide/sandboxes.md`                      |
| Sandbox config              | `reference/config.md` (section `sandbox`) |
| Sandbox helper Dockerfile   | `node_modules/void/sandbox.Dockerfile`    |
| Object storage (R2)         | `guide/storage.md`                        |
| Queues                      | `guide/queues.md`                         |
| Cron jobs                   | `guide/jobs.md`                           |
| Durable state               | `guide/durable-state.md`                  |
| Auth (Better Auth)          | `guide/auth.md`                           |
| Cloudflare integration      | `integrations/cloudflare.md`              |
| Deployment                  | `guide/deployment.md`                     |
| Bindings and inference      | `reference/resource-inference.md`         |
| Plans and limits (platform) | `guide/platform/administration/plans.md`  |

## Tool help captured from the image

Output of the tools as built in `container/Dockerfile`, saved 2026-11-05:

- `docs/tools/ctt-0.6.1-help.txt`, `docs/tools/ctt-0.6.1-encoders.txt`
- `docs/tools/basisu-2.50.0-help.txt`
- `docs/tools/vips-8.16.1-operations.txt` (`vips -l`, shows which loaders are blocked)

## Cloudflare (read 2026-11-05)

Workers and Queues

- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Queues limits: https://developers.cloudflare.com/queues/platform/limits/

Containers and Sandbox

- Containers limits and instance types: https://developers.cloudflare.com/containers/platform/limits/
- Containers pricing: https://developers.cloudflare.com/containers/platform/pricing/
- Image management (registry): https://developers.cloudflare.com/containers/guides/image-management/
- Sandbox SDK overview: https://developers.cloudflare.com/sandbox/
- Sandbox SDK reference: https://developers.cloudflare.com/sandbox/reference/
- Sandbox files: https://developers.cloudflare.com/sandbox/files/
- Sandbox commands: https://developers.cloudflare.com/sandbox/commands/
- Mount an R2 bucket in a sandbox: https://developers.cloudflare.com/sandbox/files/mount-an-r2-bucket/
- S3 mounts reference (not yet read): https://developers.cloudflare.com/sandbox/reference/s3-mounts/
- Sandbox SDK source and license: https://github.com/cloudflare/sandbox-sdk

R2

- Workers API reference: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
- Multipart uploads from Workers: https://developers.cloudflare.com/r2/api/workers/workers-multipart-usage/
- Presigned URLs: https://developers.cloudflare.com/r2/api/s3/presigned-urls/
- Limits: https://developers.cloudflare.com/r2/platform/limits/
- Object lifecycle rules: https://developers.cloudflare.com/r2/buckets/object-lifecycles/
- CORS: https://developers.cloudflare.com/r2/buckets/cors/
- Dead-letter queues: https://developers.cloudflare.com/queues/configuration/dead-letter-queues/

## Windows and WSL (read 2026-11-06)

- Containers local development: https://developers.cloudflare.com/containers/guides/local-dev/
- workers-sdk PR #14566, native Windows container dev (closed unmerged): https://github.com/cloudflare/workers-sdk/pull/14566
- workerd PR #6859, Windows container networking (unmerged): https://github.com/cloudflare/workerd/pull/6859

## ctt (SDR encoder)

Release v0.6.1, 2026-10-28 (read 2026-11-05).

- Repo: https://github.com/cwfitzgerald/ctt
- Releases: https://github.com/cwfitzgerald/ctt/releases
- Changelog: https://github.com/cwfitzgerald/ctt/blob/trunk/CHANGELOG.md
- Prebuilt binaries: https://github.com/cwfitzgerald/ctt/blob/trunk/docs/prebuilt-binaries.md
- Crate docs: https://docs.rs/crate/ctt/latest
- CLI flags (source): https://docs.rs/crate/ctt-cli/latest/source/src/args.rs
- CLI input loading (source): https://docs.rs/crate/ctt-cli/latest/source/src/lib.rs
- CLI dependencies: https://docs.rs/crate/ctt-cli/latest/source/Cargo.toml
- Library source (formats, mipmaps, KTX2 and DDS writers): https://docs.rs/crate/ctt/latest/source/src/
- `image` crate features: https://docs.rs/crate/image/0.25.10/source/Cargo.toml

## Basis Universal (HDR encoder)

Tool version 2.50.0 (read 2026-11-05).

- Repo: https://github.com/BinomialLLC/basis_universal
- Releases: https://github.com/BinomialLLC/basis_universal/releases
- Wiki: https://github.com/BinomialLLC/basis_universal/wiki
- Release notes: https://github.com/BinomialLLC/basis_universal/wiki/Release-Notes
- UASTC HDR 6x6 notes: https://github.com/BinomialLLC/basis_universal/wiki/UASTC-HDR-6x6-Support-Notes
- KTX2 details: https://github.com/BinomialLLC/basis_universal/wiki/KTX2-File-Format-Support-Technical-Details
- Current CLI help text: https://raw.githubusercontent.com/BinomialLLC/basis_universal/master/basisu_tool_help.h
- CLI source: https://raw.githubusercontent.com/BinomialLLC/basis_universal/master/basisu_tool.cpp
- Old options page (2020, stale): https://github.com/BinomialLLC/basis_universal/wiki/basisu.exe-Command-Line-Tool-Options

## libvips (newer and animated formats)

- Debian trixie `libvips-tools`: https://packages.debian.org/trixie/libvips-tools
- Debian trixie `libvips42t64`: https://packages.debian.org/trixie/libvips42t64
- Debian trixie `libheif1`: https://packages.debian.org/trixie/libheif1
- API docs (8.18): https://www.libvips.org/API/current/
- Block untrusted loaders: https://www.libvips.org/API/current/func.block_untrusted_set.html
- Developer checklist: https://www.libvips.org/API/current/developer-checklist.html
- Command line: https://www.libvips.org/API/current/using-the-cli.html
- Multipage and animated images: https://www.libvips.org/API/current/multipage-and-animated-images.html
- Function list: https://www.libvips.org/API/current/function-list.html

## Auth

- Better Auth API key plugin: https://www.better-auth.com/docs/plugins/api-key
- Advanced: https://www.better-auth.com/docs/plugins/api-key/advanced
- Reference: https://www.better-auth.com/docs/plugins/api-key/reference

## Licenses (read 2026-11-05)

| Component               | Source                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| bc7enc_rdo              | https://raw.githubusercontent.com/richgel999/bc7enc_rdo/master/LICENSE                    |
| ISPC Texture Compressor | https://github.com/GameTechDev/ISPCTextureCompressor                                      |
| etcpak                  | https://raw.githubusercontent.com/wolfpld/etcpak/master/LICENSE.txt                       |
| AMD Compressonator      | https://raw.githubusercontent.com/GPUOpen-Tools/compressonator/master/license/license.txt |
| ARM astcenc             | https://github.com/ARM-software/astc-encoder                                              |
| TinyEXR                 | https://github.com/syoyo/tinyexr                                                          |
| libheif                 | https://github.com/strukturag/libheif                                                     |
| libde265                | https://github.com/strukturag/libde265                                                    |
| dav1d                   | https://github.com/videolan/dav1d                                                         |
| libjxl                  | https://github.com/libjxl/libjxl                                                          |
| libwebp                 | https://github.com/webmproject/libwebp                                                    |
| cgif                    | https://github.com/dloebl/cgif                                                            |
| xz / liblzma            | https://raw.githubusercontent.com/tukaani-project/xz/master/COPYING                       |
| Debian liblzma5         | https://packages.debian.org/trixie/liblzma5                                               |
| Cloudflare sandbox SDK  | https://github.com/cloudflare/sandbox-sdk                                                 |

## Added in M1a (2026-11-06)

- Test fixture `fox.avif`: link-u/avif-sample-images,
  https://github.com/link-u/avif-sample-images (CC-BY-SA 4.0). Downloaded by
  `scripts/fetch-fixtures.ts` for local tests only; never committed or distributed.
- `hono/jwt` (Hono 4.13.13): `verify` checks `exp` and `nbf` only when present
  (`node_modules/hono/dist/utils/jwt/jwt.js`), so the gate requires `exp` itself.
- `uuid` 14.0.3 (MIT), `v7()`.
- Void D1 guide (`node_modules/void/docs/guide/database/d1.md`): read replication and
  `withSession("first-primary")`. Void server routing guide: `withValidator` error shape.
- ctt-cli 0.6.1 source (crates.io): `image` 0.25 with default features, decoded with
  `image::load_from_memory`.
- DXGI_FORMAT, D3DFORMAT and VkFormat values used by the sniffer; float and compressed
  codes checked against files ctt and basisu wrote (`server/services/sniff.ts`).

## Added in M1b (2026-11-07)

- Cloudflare limits: queue consumer wall time 15 minutes
  (https://developers.cloudflare.com/queues/platform/limits/); R2 single `put` 5 GiB
  minus 5 MiB, streams need a known length (`FixedLengthStream`)
  (https://developers.cloudflare.com/r2/platform/limits/,
  https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).
- Void guides: cron jobs (`node_modules/void/docs/guide/jobs.md`), queues
  (`guide/queues.md`: `maxRetries`, `retryDelay`, no dead-letter queue), sandboxes
  (`guide/sandboxes.md`: `files.stat`, streaming `readFile`, `SandboxLimitError`).
- `@modelcontextprotocol/server` 2.3.1 (MIT): `createMcpHandler`,
  `McpServer.registerTool`, `originValidationResponse`; read from the package's
  `.d.mts` and `dist`. Tool input validation errors come back as `isError` results
  (`validateToolInput`).
- Bench fixtures (CC0, Poly Haven, local use only, `dl.polyhaven.org/file/ph-assets/`):
  `HDRIs/exr/{4k,8k}/kloofendal_48d_partly_cloudy_puresky_{4k,8k}.exr` and
  `Textures/png/8k/brick_wall_001/brick_wall_001_diffuse_8k.png`.
- npm 11.20 `npm help install-scripts`: dependency install scripts are blocked unless
  listed in `allowScripts`; `approve` writes version-pinned entries (read 2026-11-07, WSL).
