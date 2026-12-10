# Cloudflare image products and Resonite asset variants, compared with Paparazzi

Research, 2026-12-09. Nothing here is built. The Operator accepted every recommendation
in section 8 on 2026-12-09; they are recorded in `docs/DECISIONS.md` and planned in
`docs/roadmap/v2.md` (stages A, B and C became M4, M5 and M6). Tags:

- **[CF]** read in current Cloudflare docs or the Cloudflare OpenAPI spec on 2026-12-09
- **[WIKI]** read on wiki.resonite.com on 2026-12-09
- **[CODE]** read in this repository
- **[UNVERIFIED]** believed true, not checked against a primary source this session

## 1. Summary

- **Paparazzi and Cloudflare Images barely overlap.** Cloudflare Images makes web images
  (resize, crop, WebP, AVIF, JPEG, overlays) for browsers. Paparazzi makes GPU textures
  (BCn, ETC, ASTC in DDS and KTX2) for engines. Cloudflare offers no texture format at all
  [CF]. They fit together as two halves of one asset pipeline: Cloudflare does the cheap,
  fast 2D edits at the edge, and Paparazzi does the heavy encoding in a sandbox.
- **The biggest gap is basic image editing before encoding.** Paparazzi cannot resize,
  cap the size, crop, pad to a power of two, or swizzle channels [CODE]. Every Resonite
  texture variant has a width and height, and every Cloudflare transformation starts with
  width and height. This is the first thing to add.
- **MCP: the Operator is mostly right.** No Cloudflare MCP server has image tools. The
  general Cloudflare API MCP server (`mcp.cloudflare.com`) can call the Images REST API
  (upload, list, variants, signing keys) because those endpoints are in the OpenAPI spec
  [CF]. It cannot run transformations by URL or the Workers binding, which is where
  the image editing happens. So "an MCP server that edits and encodes images" is open
  ground, and Paparazzi already has the MCP route, the job queue and the sandbox for it.
- **Resonite's variant list maps closely onto Paparazzi's outputs.** The BC1, BC3, BC4,
  BC6H, BC7 and ASTC formats, mipmaps, quality, Crunch and LZMA in Resonite's texture
  variant table [WIKI] are the same formats Paparazzi encodes, plus the Crunch and LZMA
  extras that SPEC 3.2 already lists as opt-ins. Paparazzi cannot produce a Resonite
  variant _file_: the file format is not documented, and only Resonite's cloud makes
  variants [WIKI]. What Paparazzi can do is produce the same compressed data, and
  prepare assets before they are imported.
- **Recommended order:** (1) a "prepare" step (resize, max size, power of two, swizzle,
  normal-map packing) inside the existing job; (2) Crunch and LZMA outputs plus engine
  presets, including a Resonite-like preset; (3) cheap inspection and preview tools that
  wrap the Cloudflare Images binding; (4) optional mesh work, only if there is demand.
  Leave Cloudflare Images storage and delivery, Browser Run and AI generation alone for
  now.

## 2. What Paparazzi has today

Built and deployed (M0, M1a, M1b closed 2026-11-07) [CODE, `docs/roadmap/v1.md`]:

- Inputs: PNG, JPEG, TIFF, BMP, GIF and WebP (still and animated), AVIF, JPEG XL, EXR,
  Radiance HDR, uncompressed DDS and KTX2. Sniffed from bytes. HEIC, TGA and compressed
  DDS/KTX2 are rejected.
- Outputs: BC1 to BC7 (BC4/BC5 signed and unsigned, BC6H), ETC1/ETC2/EAC, ASTC LDR at
  all 14 block sizes, ASTC HDR 4x4 and 6x6, UASTC HDR 6x6 intermediate, uncompressed
  formats. DDS (default) and KTX2, with optional zstd or zlib supercompression.
- Options: `usage` preset, `format`, `container`, `quality` (fast, normal, high),
  `mipmaps`, `mipFilter`, `colorSpace`, `alpha`, `supercompression`, `frames` (texture
  array or first frame), `cubemap` (cross, strip, panorama), `flipY`.
- Cubemaps from cross, strip and panorama, including ASTC HDR cubemaps through a face
  splitter. Animated inputs become texture arrays (up to 256 frames).
- Tools in one sandbox image: ctt 0.6.1, basisu 2.50.0, libvips 8.16.1, djxl, xz.
- HTTP API: multipart uploads through the Worker, jobs, results with range support,
  `GET /api/formats`. Queue consumer drives a `standard-4` sandbox per job, 13-minute
  budget, cost check at job start, sweeper cron.
- MCP at `POST /api/mcp`, stateless, six tools: `list_formats`, `create_upload`,
  `complete_upload`, `submit_job`, `get_job_status`, `get_result`. Same services and
  zod schemas as HTTP.
- Auth: an HS256 JWT minted by a local script.

Planned, not built: API keys and MCP OAuth through Better Auth, ownership checks,
concurrency caps, golden test corpus (M2); Basis Universal, Crunch and LZMA outputs "only
if users ask" (M2); pricing (M3). One output and one input per job (the API shape allows
more later).

Not present at all [CODE, `server/services/options.ts`]: resize or max size, crop, pad,
power-of-two rounding, channel swizzle (ctt has `--swizzle` but it is not exposed),
cubemap face size (ctt has `--cubemap-face-size`, not exposed), normal-map specific
handling, image metadata or inspection without a job, previews, several outputs per job,
3D (volume) textures, meshes, audio.

## 3. Cloudflare: what exists and how it compares

### 3.1 Cloudflare Images

Sources: [limits and formats](https://developers.cloudflare.com/images/get-started/limits/),
[features](https://developers.cloudflare.com/images/optimization/features/),
[transformation binding](https://developers.cloudflare.com/images/optimization/binding/),
[storage binding](https://developers.cloudflare.com/images/storage/binding/),
[draw overlays](https://developers.cloudflare.com/images/optimization/draw-overlays/),
[variants](https://developers.cloudflare.com/images/optimization/hosted-images/create-variants/),
[signed URLs](https://developers.cloudflare.com/images/optimization/hosted-images/serve-private-images/),
[pricing](https://developers.cloudflare.com/images/pricing/). All [CF].

- **Formats.** Input: PNG, JPEG, GIF and WebP (with animation), SVG, HEIC, TIFF (first
  page), AVIF (Enterprise only). Output: PNG, JPEG, GIF, WebP, SVG, AVIF, plus
  `format=json` for metadata. No DDS, KTX2, BCn, ETC or ASTC. No EXR or Radiance. 16-bit
  and HDR are not mentioned.
- **Limits.** Remote images up to 100 MB, hosted images up to 10 MB, 100 megapixels,
  12,000 px on a side (AVIF 1,200 px). Animations: 100 megapixels summed over frames,
  and over 50 megapixels they are delivered untransformed. The binding's `.input()`
  takes at most **20 MB**.
- **Transformations** (by URL `/cdn-cgi/image/...` or the binding): `width`, `height`,
  `fit` (scale-down, contain, cover, crop, pad, squeeze, scale-up, aspect-crop), `gravity`
  (including face and auto), `trim`, `rotate` (90/180/270), `flip`, `blur`, `sharpen`,
  `brightness`, `contrast`, `gamma`, `saturation`, `background`, `border`, `segment=foreground`
  (background removal), `upscale=generate` (AI upscaling), `quality`, `format`, `anim`,
  `metadata`, `dpr`, `zoom`, `onerror`.
- **Workers binding** (`env.IMAGES`): `.input(stream)` then chained `.transform()`,
  `.draw()` and `.output({ format })`; `.text()` renders text with a font;
  `.info(stream)` returns format, size, width and height and is **free**. Binding output
  is not cached.
- **Draw and overlay**: images or text over an image, with opacity, repeat, position and
  composite modes (`over`, `in`, `atop`, `out`, `xor`, `lighter`).
- **Storage** (Images Paid only): upload, direct creator upload URLs, list with metadata
  filters, details, bytes, update, delete.
- **Variants**: up to 100 named presets (for example `thumbnail`) for stored images.
- **Signed URLs**: HMAC-SHA256 over path and `exp`, with account signing keys; a variant
  can be made always public. Not available for images with custom ID paths.
- **Pricing**: 5,000 unique transformations a month free, then $0.50 per 1,000 unique
  transformations (a source plus its parameters, counted once a month; binding calls
  count the same way, `.info()` is free). Storage $5 per 100,000 images a month,
  delivery $1 per 100,000. Free plan stops new transformations past 5,000 with error
  9422 instead of charging.

### 3.2 Newer media services

- **Media Transformations** ([docs](https://developers.cloudflare.com/stream/transform-videos/),
  [binding](https://developers.cloudflare.com/stream/transform-videos/bindings/)) [CF]:
  short videos (MP4 H.264, input under 100 MB and 10 minutes) to an MP4 clip, a still
  `frame`, a JPEG `spritesheet`, or M4A `audio`. Width and height 10 to 2,000 px. Same
  price as image transformations, but a video or audio output costs one transformation
  per second of output. The Workers binding (`env.MEDIA`) is in open beta and not billed
  yet; after beta every binding call is billed, not only unique ones.
- **Browser Run** (formerly Browser Rendering; [pricing](https://developers.cloudflare.com/browser-run/pricing/))
  [CF]: headless Chrome with a screenshot endpoint and a `/snapshot` endpoint. Workers
  Paid includes 10 browser hours a month, then $0.09 an hour. It has its own MCP server.
- **Workers AI image models** ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/),
  [models](https://developers.cloudflare.com/workers-ai/models/)) [CF]: text-to-image and
  editing (FLUX.1 schnell, FLUX.2 dev and klein, Leonardo, SDXL, SD 1.5 inpainting),
  classification (ResNet-50) and vision models that describe images (Llama 3.2 Vision,
  Moondream 3.1). FLUX.1 schnell is very cheap ($0.0000528 per 512x512 tile plus
  $0.0001056 per step). Neurons cost $0.011 per 1,000, with 10,000 free a day. The
  catalog has no upscaler, segmentation, depth, normal-map or 3D model; upscaling and
  background removal are in Images instead (`upscale=generate`, `segment`).

### 3.3 MCP: checked, not assumed

Sources: [Cloudflare's own MCP servers](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/),
[mcp-server-cloudflare](https://github.com/cloudflare/mcp-server-cloudflare) [CF].

- Current managed servers: the Cloudflare API server (`mcp.cloudflare.com/mcp`, Code Mode
  with `search` and `execute` over the whole API), Documentation, Containers, Browser Run
  (fetch, markdown, screenshots), DEX, CASB, plus Blog, Demo Day and Agents SDK docs. Older
  product servers are deprecated in favour of the API server.
- None has image tools. The docs pages never mention Images or Media Transformations.
- The Images REST API **is** reachable through the API server: I listed the
  OpenAPI spec through that server's `search` tool and found `/accounts/{account_id}/images/v1`
  (upload, list, details, blob, update, delete), `/images/v1/variants`, `/images/v1/keys`
  (signing keys), `/images/v1/direct_upload`, `/images/v1/stats`, `/images/v2` and zone
  `/images/v1/flows`. So an agent can manage _stored_ Cloudflare Images through MCP today,
  with raw API calls.
- Transformations by URL and the `IMAGES` and `MEDIA` bindings are not REST endpoints,
  so no Cloudflare MCP server can resize, convert or overlay an image. Nor can any of them
  produce a texture.

Conclusion: an MCP server that _processes_ images (edit, encode, inspect) does not exist
from Cloudflare. Paparazzi could be that server.

### 3.4 Comparison table: Cloudflare against Paparazzi

| Capability                                       | Cloudflare                           | Paparazzi today                        | Recommendation                                                                                                                                                |
| ------------------------------------------------ | ------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GPU texture encoding (BCn, ETC, ASTC, DDS, KTX2) | No                                   | Yes, the core product                  | Paparazzi's own ground                                                                                                                                        |
| HDR inputs (EXR, Radiance) and BC6H, ASTC HDR    | No                                   | Yes                                    | Paparazzi's own                                                                                                                                               |
| Cubemaps, texture arrays, mipmaps                | No                                   | Yes                                    | Paparazzi's own                                                                                                                                               |
| Web formats out (WebP, AVIF, JPEG, PNG)          | Yes                                  | No                                     | **Wrap** (previews, thumbnails); not a product line                                                                                                           |
| Resize, fit, crop, pad                           | Yes                                  | No                                     | **Build in the sandbox** (libvips), because inputs are often over 20 MB, HDR or 16-bit; Cloudflare only for previews                                          |
| Rotate, flip                                     | Yes                                  | flipY only                             | Build in the sandbox with libvips (already there)                                                                                                             |
| Colour edits (brightness, gamma, sharpen, blur)  | Yes                                  | No                                     | Leave; texture users rarely want them                                                                                                                         |
| Trim, border, background fill                    | Yes                                  | No                                     | Leave, except background fill for alpha removal (build)                                                                                                       |
| Overlay and text (`draw`, `text`)                | Yes                                  | No                                     | Leave; possible later for contact sheets (wrap)                                                                                                               |
| Background removal (`segment`)                   | Yes                                  | No                                     | Leave; maybe wrap later for sprite cut-outs                                                                                                                   |
| AI upscale (`upscale=generate`)                  | Yes                                  | No                                     | Leave for now; flag as a possible paid extra                                                                                                                  |
| Metadata (`.info`, `format=json`)                | Yes, `.info()` free                  | Only inside a job's measuring step     | **Wrap** `.info()` for a free, instant `inspect` tool on web formats; sandbox for the rest                                                                    |
| Image storage, named variants, delivery          | Yes (Images Paid)                    | R2, 7-day outputs, auth-gated download | **Leave**; textures are not served to browsers, and R2 is cheaper                                                                                             |
| Signed URLs                                      | Yes (hosted images only)             | JWT on every download                  | **Use the idea, not the product**: signed, expiring download links for results (HMAC in our own Worker), so agents can hand a link to tools without our token |
| Direct creator upload                            | Yes (hosted images only)             | Multipart through the Worker           | Leave; ours handles 1 GiB and HDR                                                                                                                             |
| Video frames, spritesheets, audio                | Yes (Media Transformations)          | No                                     | **Wrap later**: video to frame or flipbook atlas, then encode; the binding is free during beta                                                                |
| Web page screenshots                             | Yes (Browser Run)                    | No                                     | Leave; unrelated to textures                                                                                                                                  |
| Text-to-image                                    | Yes (Workers AI)                     | No                                     | Leave; generation is another product. Possible later: seamless texture generation into the same pipeline                                                      |
| Image description, tagging                       | Yes (vision models)                  | No                                     | Leave for now; possibly auto-detect "this looks like a normal map" later                                                                                      |
| MCP                                              | API server only; no processing tools | Yes, six tools                         | **Paparazzi's opening**: extend our MCP with prepare, inspect and preset tools                                                                                |

## 4. Resonite asset variants: what they are and how they compare

Main source: [Asset variant](https://wiki.resonite.com/Asset_variant) (edited 2026-12-09),
with [Texture compression formats](https://wiki.resonite.com/Texture_Compression_Formats),
[Default file formats](https://wiki.resonite.com/Default_file_formats),
[Supported formats](https://wiki.resonite.com/Supported_Formats),
[Image import](https://wiki.resonite.com/Image_Import),
[Custom shaders](https://wiki.resonite.com/Custom_shaders),
[Infrastructure](https://wiki.resonite.com/Infrastructure) [WIKI].

General facts [WIKI]:

- Resonite's cloud makes variants of uploaded assets automatically, for example a 2k copy
  of a 4k texture whose `MaxSize` is 2k. Variants do not count against storage.
- The wiki warns that variants are "heavily an implementation detail" and should not be
  relied on.
- No page gives a variant identifier string, a file layout, or source code. Cubemap and
  mesh have no pages of their own (red links), and the mesh table is mislabelled
  "Cubemap variant properties".
- Variants are made by Resonite's own "Asset Variant System workers"; the Infrastructure
  page says Resonite does not want outside help with them.
- The wiki lists exactly five variant types: Texture2D, Texture3D, Cubemap, Mesh and
  Shader. There is **no audio variant**.

### 4.1 Each variant

**Texture2D** [WIKI]

- What: a 2D texture for materials.
- Parameters: `version`; `filtering` (mip filter: `Bilinear`, `Box`, `Lanczos3`);
  `compression`; `quality` (integer); `width`, `height`; `mips` (boolean);
  `colorPreprocess` (`None`, `sRGB`, `HDRsRGB`, `LogLUV`, `RGBM`); `alphaPreprocess`
  (`None`, `sRGB`, `LogLUV`, `RGBM`).
- `compression` values: `RawRGBA`, `RawRGBAHalf`, `BC1_Crunched`, `BC3_Crunched`,
  `BC3nm_Crunched`, `BC1_Crunched_Non_Perceptual`, `BC3_Crunched_Non_Perceptual`,
  `BC1_LZMA`, `BC3_LZMA`, `BC3nm_LZMA`, `BC4_LZMA`, `BC6H_LZMA`, `BC7_LZMA`,
  `ETC2_RGB_Crunched`, `ETC2_RGBA8_Crunched`, `ETC2_RGB_LZMA`, `ETC2_RGBA8_LZMA`,
  `ASTC_4x4_LZMA` to `ASTC_12x12_LZMA` (4x4, 5x5, 6x6, 8x8, 10x10, 12x12).
- Notes from the compression page: BC1 is the default without alpha, BC3 with alpha.
  `BC3nm` is a Resonite-only normal-map layout: red and alpha swapped, green copied to
  blue, red cleared. Crunch is lossy on top of BCn. LZMA is lossless on top of BCn.
  ETC2 and ASTC "cannot be utilized" because mobile is not supported now.
- The wiki does not explain `LogLUV`, `RGBM` or `HDRsRGB`, or the `quality` range.
- Container: not documented.

**Texture3D** [WIKI]

- What: a volume texture built from stacked slices, used for colour LUTs and volume data.
  Imported from `.cube` LUT files or a packed 2D image.
- Parameters: the same as Texture2D, with `depth` added.

**Cubemap** [WIKI]

- Parameters: the same as Texture2D, except one `size` instead of `width` and `height`.
- Resonite saves baked reflection probes as its own "cubemap file".

**Mesh** [WIKI]

- Parameters: `version`; `compression` (`None`, `LZ4`, `LZMA`); `datatype` (`Mesh`,
  `MeshCollider`, `DualSidedMeshCollider`, `ConvexHullCollider`).
- Every mesh is stored as **MeshX**, which the wiki calls exclusive to Resonite, with no
  layout published.

**Shader** [WIKI]

- Parameters: `variant` (a bit field from material properties); `platform`
  (`WindowsDX11`, `LinuxOpenGL`, `AndroidOpenGL`).
- Custom shaders are not supported, and the shader page dates from 2024.

Related, not a variant: audio is imported as WAV, OGG or FLAC, and voice clips are saved
as Ogg Vorbis [WIKI].

### 4.2 Comparison table: Resonite variants against Paparazzi

Tool licences in this table are from memory and marked [UNVERIFIED] unless the SPEC
already records them.

| Variant item                            | Linux tools that could produce it                                                 | Paparazzi today                                                                          | Only Resonite can produce                                         |
| --------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| BC1, BC3, BC4, BC6H, BC7 data           | ctt (MIT/Apache/Zlib, in image)                                                   | **Yes**                                                                                  | The variant file around the data                                  |
| ETC2 RGB, ETC2 RGBA8 data               | ctt                                                                               | **Yes**                                                                                  | Same                                                              |
| ASTC 4x4 to 12x12 data                  | ctt, basisu (Apache-2.0)                                                          | **Yes**                                                                                  | Same                                                              |
| `RawRGBA`, `RawRGBAHalf`                | ctt (`rgba8unorm`, `rgba16float`)                                                 | **Yes**                                                                                  | Same                                                              |
| `BC3nm` normal layout                   | ctt `--swizzle` (for example `0ggr`) then BC3                                     | **No**: ctt can do it, but swizzle is not exposed                                        | The `IsNormalMap` flag and variant file                           |
| `_LZMA` (LZMA over BCn)                 | xz / liblzma (0BSD, in image)                                                     | **No**: opt-in in SPEC, not built. Resonite's exact LZMA framing is unknown [UNVERIFIED] | Byte-exact Resonite LZMA files                                    |
| `_Crunched` (Crunch over BCn and ETC2)  | crunch; the ETC2 mode is only in Unity's fork (Zlib licence [UNVERIFIED])         | **No**: opt-in in SPEC, licence still "not checked" (SPEC 11)                            | Which crunch fork Resonite uses is unknown [UNVERIFIED]           |
| `_Non_Perceptual`                       | crunch's perceptual flag, or ctt `--output-color-space linear`                    | Partly (`colorSpace` exists for ctt)                                                     | —                                                                 |
| `width`, `height`, `MaxSize` downsizing | libvips `resize` (in image), ctt mip chain                                        | **No resize**                                                                            | —                                                                 |
| `mips`                                  | ctt, basisu                                                                       | **Yes**                                                                                  | —                                                                 |
| `filtering` `Bilinear`, `Lanczos3`      | ctt `triangle`, `lanczos3`                                                        | **Yes**, approximately                                                                   | —                                                                 |
| `filtering` `Box`                       | basisu `-mip_filter box`; ctt has none                                            | **No** (basisu not used for LDR yet)                                                     | —                                                                 |
| `quality` integer                       | ctt preset or basisu `-quality 1..100`                                            | Three levels only                                                                        | Mapping to Resonite's scale is unknown                            |
| `colorPreprocess` sRGB                  | ctt colour spaces                                                                 | **Yes**                                                                                  | —                                                                 |
| `HDRsRGB`, `LogLUV`, `RGBM`             | Short pixel maths in our own tool, or libvips arithmetic                          | **No**                                                                                   | Resonite's exact formulas are not published [UNVERIFIED]          |
| Texture3D                               | ctt `--volume` (passthrough only); basisu cannot do 3D ASTC [UNVERIFIED]          | **No**; volumes are a candidate non-goal (SPEC 1)                                        | —                                                                 |
| `.cube` LUT to volume                   | Small parser of our own (text format)                                             | **No**                                                                                   | —                                                                 |
| Cubemap from cross, strip, panorama     | ctt (+ splitter, basisu for HDR)                                                  | **Yes**                                                                                  | —                                                                 |
| Cubemap `size` (face size)              | ctt `--cubemap-face-size`                                                         | **No**: not exposed                                                                      | —                                                                 |
| Mesh `LZ4` / `LZMA`                     | lz4 (BSD-2), xz                                                                   | **No**                                                                                   | MeshX itself                                                      |
| Mesh simplification, LODs, compression  | meshoptimizer and gltfpack (MIT), Draco (Apache-2.0), Assimp (BSD-3) [UNVERIFIED] | **No**                                                                                   | MeshX itself                                                      |
| `ConvexHullCollider`                    | qhull, V-HACD (BSD-3), CoACD (MIT) [UNVERIFIED]                                   | **No**                                                                                   | Resonite's collider data                                          |
| Shader variants                         | None outside Resonite                                                             | **No**                                                                                   | **Yes, entirely** (compiled for Resonite's renderer per platform) |
| Audio (not a variant)                   | ffmpeg (LGPL build), opus-tools, vorbis-tools [UNVERIFIED]                        | **No**                                                                                   | —                                                                 |

What only the Resonite engine or cloud can produce [WIKI]:

- any variant _file_ that Resonite will load, because the formats (Bitmap2D-style texture
  files, cubemap files, MeshX) are not documented;
- MeshX meshes and collider data;
- shader variants;
- `BC3nm` assets with the `IsNormalMap` flag set inside Resonite.

Paparazzi also cannot attach a variant to a Resonite asset, because variants are keyed to
assets in Resonite's cloud. The task forbids posting to Resonite, and this report does
not suggest it.

What Paparazzi _can_ honestly offer a Resonite creator:

- the same compressed data and settings, so a creator can preview size and quality
  before import;
- DDS files with their own mipmaps. The image importer reads DDS and "allows custom
  mipmaps" [WIKI]. Whether Resonite keeps BCn data from a DDS or re-encodes it is
  [UNVERIFIED]; test it in Resonite by hand before promising anything;
- preparation: resizing to sensible sizes, power-of-two padding, normal-map packing,
  `.cube` LUT checks, and lighter meshes before upload;
- a "Resonite-like" preset that picks the format Resonite would pick (BC1 without alpha,
  BC3 with alpha, BC3nm for normal maps, BC6H for HDR).

## 5. Gaps in Paparazzi

Ranked by how much they block real use:

1. **No resize or size cap.** No `maxSize`, `width`, `height`, `fit`, or power-of-two
   rounding. Both sources start here.
2. **No channel control.** No `swizzle`, so no BC3nm, no packed mask maps (for example
   metallic, occlusion, roughness in one texture), no alpha removal.
3. **Crunch and LZMA not built.** Both are listed as opt-ins in SPEC 3.2 and are central
   to Resonite's variant list.
4. **One output per job.** Real pipelines want a set (for example BC7 DDS plus ASTC KTX2
   plus a small WebP preview) from one upload. The API shape allows it already.
5. **No cheap inspection.** An agent cannot ask "what is this file?" without running a
   sandbox job.
6. **No preview.** An agent or person cannot see a result. A WebP decode of the
   encoded texture would make quality visible.
7. **No signed result links.** Downloads need our token, so an agent cannot pass a link
   on.
8. **No engine presets.** `usage` covers colour, normal, mask and HDR, but not "for
   Unity", "for Godot" or "like Resonite".
9. **No 3D textures, LUTs, meshes or audio.** Volume textures are a candidate non-goal;
   meshes and audio are new domains.
10. **M2 items still open:** API keys, MCP OAuth, ownership checks. Anything opened to
    other users waits on these.

## 6. Cohesion points and synergies

- **Same sandbox, new steps.** libvips is already in the image and already used for
  frames and flips. Resize, pad, crop and channel work are a few more `vips` steps
  ahead of ctt in the same job, with no new dependency.
- **ctt already has the flags.** `--swizzle` and `--cubemap-face-size` exist in ctt
  0.6.1 [CTT, SPEC 2.1] and only need to be exposed and validated.
- **Edge and sandbox split.** Cloudflare's `IMAGES` binding gives free `.info()` and
  cheap previews inside the Worker. That removes the need to start a sandbox for small
  questions. The 20 MB input limit and the lack of HDR keep the heavy work in the
  sandbox.
- **One MCP, two engines.** Agents should not need to know whether a step ran on the edge
  or in a container. Paparazzi's MCP can route like the routing table already does.
- **Resonite's variant table is a ready-made preset spec.** Its format names and
  parameters line up with Paparazzi's options (`compression` with `format` plus Crunch or
  LZMA; `mips` with `mipmaps`; `filtering` with `mipFilter`; `colorPreprocess` with
  `colorSpace`; `width` and `height` with the missing resize).
- **Workers AI as an optional helper.** A vision model could tag an upload ("normal map",
  "albedo", "has alpha") to suggest a `usage`. This is a nice extra, never a default.
- **Media Transformations for flipbooks.** A short video to a spritesheet, or to frames,
  feeds the existing texture-array path.

## 7. Staged plan

Each stage keeps the current base: Void app, services in `server/services/`, one zod
schema per operation shared by HTTP and MCP, the queue, the sandbox. Costs use SPEC 12
figures (`standard-4` busy about $0.0067 a minute) and Cloudflare prices above; they are
rough.

### Stage A: prepare step inside the job (recommended first)

- **What**: new output options, applied by libvips and ctt before encoding:
  - `maxSize` (longest side), or `width` and `height` with `fit` (`contain`, `cover`,
    `fill`);
  - `powerOfTwo` (`none`, `up`, `down`, `nearest`), with `pad` or `stretch`;
  - `swizzle` (four characters from `rgba01`, passed to ctt);
  - `usage: "normal"` gains a `normalLayout` option (`rg`, `bc3nm`);
  - `cubemapFaceSize`.
- **Value**: high. Fixes gap 1 and 2, needed for any engine preset, and matches
  `MaxSize` variants.
- **Effort**: small to medium (one session). New validation rules in `resolveOutput`,
  new steps in `routing.ts`, unit tests per row, smoke cases. The cost check must use the
  _output_ size.
- **Running cost**: about the same or lower per job (smaller outputs encode faster); no
  new services.
- **Risks**: resizing HDR and 16-bit sources. libvips handles float images but blocks the
  Radiance loader, and EXR is not readable by libvips. So HDR resizing must use ctt's
  mip chain (pick a mip level) or basisu; decide per lane. Resize in linear light for
  sRGB sources.
- **Shapes**: no new tool or route; `submit_job` and `POST /api/jobs` take the new
  fields, and `list_formats` and `GET /api/formats` describe them.

### Stage B: Crunch, LZMA and presets

- **What**:
  - `compression: "crunch" | "lzma"` as a final step (SPEC 3.2 opt-ins);
  - `preset` values such as `resonite`, `unity`, `godot`, `web-ktx2` that fill in format,
    container, mips and the stage A options;
  - several outputs per job (gap 4).
- **Value**: medium to high. Crunch and LZMA are what Resonite-style pipelines use, and
  presets make the MCP much easier for agents.
- **Effort**: medium. Crunch needs a licence check, a build stage in the Dockerfile and a
  choice of fork. Batches touch the job table, the result route and the cost check.
- **Running cost**: Crunch is CPU heavy [UNVERIFIED]; measure with `bench-production.ts`
  and add it to `cost.ts`. LZMA is cheap.
- **Risks**: Crunch maintenance (SPEC 11 already flags it). Calling a preset `resonite`
  can suggest compatibility we cannot prove; name it "Resonite-like" in docs and say
  plainly that it does not make a Resonite variant file.
- **Shapes**:
  - MCP `list_presets` (read-only) and `submit_job` with `preset`, `outputs: [...]`
    (up to N);
  - HTTP `GET /api/presets` and `POST /api/jobs` with several outputs;
  - `GET /api/jobs/:id/results/:n` for each output.

### Stage C: instant tools on the edge (wrap Cloudflare Images)

- **What**:
  - `inspect_upload`: format, size, dimensions, alpha, frame count. Uses the free
    `.info()` for web formats under 20 MB, and the stored sniff data for the rest.
  - `preview_result`: a small WebP of an encoded texture, so agents and people can see
    quality.
  - Signed, expiring result links.
- **Value**: medium. Agents get answers in milliseconds, without starting a sandbox.
  Previews make Paparazzi feel like a product.
- **Effort**: small for inspect and signed links; medium for preview. Cloudflare cannot
  read DDS or KTX2, so the preview needs a decode step in the sandbox (ctt or basisu to
  PNG), then the binding or libvips to WebP. A preview could be a third output of the
  same job, which is cheaper than a second job.
- **Running cost**: `.info()` is free. Transformations cost $0.50 per 1,000 past 5,000 a
  month, which is small. Requires adding the `images` binding (check Void supports it;
  [UNVERIFIED], read the Void config docs first).
- **Risks**:
  - a new binding means a new Cloudflare product on the bill;
  - Images Free stops at 5,000 with error 9422, so handle that error;
  - signed links skip the auth check, so keep them short-lived and scoped to one result.
- **Shapes**:
  - MCP `inspect_upload { uploadId }`, `get_preview { jobId }`,
    `get_result { jobId, signed?: true }`;
  - HTTP `GET /api/uploads/:id/info`, `GET /api/jobs/:id/preview`,
    `GET /api/jobs/:id/result?sig=...&exp=...`.

### Stage D: video to flipbook (wrap Media Transformations), optional

- **What**: a short MP4 or GIF becomes frames or a spritesheet, then a texture array or
  atlas.
- **Value**: low to medium; useful for VR and game effects.
- **Effort**: medium. It needs the `MEDIA` binding, which is in beta.
- **Running cost**: free during beta. Afterwards, every binding call is billed, so store
  the result.
- **Risks**: beta API changes; 100 MB and 10-minute input limits.
- **Shapes**: `submit_job` with `source: "video"` and `frames: { count | fps }`, or a
  separate `create_flipbook` tool; HTTP is the same job route.

### Stage E: meshes, only if there is demand

- **What**: a separate lane for glTF and GLB: simplify into LODs, meshopt or Draco
  compression, convex hulls for colliders, all with permissive tools. It does **not**
  write MeshX.
- **Value**: unknown. It is a new product area. It mirrors Resonite's mesh variants
  (compression, collider types) for engines in general.
- **Effort**: large. It needs new sniffing, a new routing table, a bigger image and its
  own golden corpus.
- **Running cost**: similar sandbox time per job.
- **Risks**: scope creep away from textures; Assimp parsing untrusted files is a security
  surface; Blender (GPL, very large) must stay out.
- **Shapes**: MCP `submit_mesh_job { inputs, outputs: [{ format: "glb", lods, compression,
  collider }] }`; HTTP `POST /api/mesh-jobs`, or the same `/api/jobs` with `kind: "mesh"`.

### Left out on purpose

- **Cloudflare Images storage, variants and delivery as Paparazzi's store.** Textures are
  not served to browsers, R2 is cheaper, and Images cannot hold DDS or KTX2.
- **Browser Run.** It has nothing to do with textures.
- **Workers AI generation.** Generation is another product. Revisit only for seamless
  texture generation feeding the encoder.
- **HDR preprocessing (`LogLUV`, `RGBM`).** Without Resonite's formulas this would only
  look compatible. Revisit if a user asks, as a general "encode HDR into LDR" option.
- **3D (volume) texture compression and shader variants.** Volumes are a candidate
  non-goal; shader variants are Resonite-only.
- **Audio transcoding.** Audio is not a variant type, and it is a different domain.

## 8. Decisions for the Operator

1. **Build the prepare step (stage A) next, before or alongside M2?**
   Recommendation: yes, as its own milestone after the M2 safety items. It is the
   largest gap and needs no new dependency.
2. **Where does HDR resizing happen?** Options: ctt mip level selection, basisu, or reject
   resizing for EXR and Radiance at first. Recommendation: reject at first with a clear
   message, then add the ctt mip approach after a test.
3. **Build Crunch and LZMA now, or keep "only if users ask"?** Recommendation: LZMA now
   (cheap, xz is already in the image); Crunch only after the licence and fork check in
   SPEC 11.
4. **Offer a "Resonite-like" preset, and what to call it?** Recommendation: yes, named
   "Resonite-like" in UI copy. State plainly that Paparazzi cannot make Resonite variant
   files. First test by hand in Resonite whether DDS imports keep their BCn data and
   mipmaps.
5. **Add the Cloudflare `images` binding (stage C)?** It adds a product to the bill.
   Recommendation: yes for `.info()` (free) and previews, after checking that Void
   supports the binding.
6. **Signed result links?** Recommendation: yes, short-lived (for example 15 minutes) and
   one result per link, built in our Worker. It is not a Cloudflare Images feature
   (that only covers stored images).
7. **Several outputs per job now?** Recommendation: yes, together with presets (stage B).
   The API already has the list shape.
8. **Meshes (stage E)?** Recommendation: not now. Decide after there is demand from users
   of the texture product.
9. **Media Transformations flipbooks (stage D)?** Recommendation: wait until the binding
   leaves beta.
10. **Should SPEC 1 non-goals now say "no web image delivery, no Resonite variant files,
    no shader work"?** Recommendation: yes. It keeps the product clearly separate from
    Cloudflare Images and honest about Resonite.

## 9. Unverified items to check before building

- Resonite's LZMA framing and Crunch fork, and whether DDS imports keep BCn data.
- Meaning and formulas of `HDRsRGB`, `LogLUV`, `RGBM` in Resonite.
- Licences of crunch (Unity fork), meshoptimizer, Draco, Assimp, V-HACD, CoACD, qhull,
  lz4, ffmpeg builds (from memory here).
- Whether Void 1.4.0 can declare `images` and `media` bindings.
- Crunch encode speed on `standard-4`.
- Whether basisu can encode 3D ASTC.
