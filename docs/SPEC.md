# Paparazzi: texture conversion service plan

Legend

- [OK] seen in docs or tool READMEs during research
- [VOID] confirmed in the Void 1.4.0 docs (`node_modules/void/docs/`)
- [CF] confirmed in Cloudflare's docs (read 2026-11-05)
- [CTT] confirmed in ctt 0.6.1 docs or source
- [BASISU] confirmed in Basis Universal docs or the `basisu` 2.50.0 help text
- [UNVERIFIED] believed true, not confirmed (same meaning as VERIFY in
  `docs/TECH_STACK.md`)
- [?] open question, needs a decision or a test
- [STACK] answered or shaped by `docs/TECH_STACK.md`

Every source behind these tags is listed in `docs/REFERENCES.md`.

## 1. Goal

A Cloudflare-hosted service that converts source images into
GPU-compressed textures. Exposed as an HTTP API and as an MCP server.
Built to look like a product. Get it working first; pricing comes last
(section 12).

Target engine: any. The service writes both DDS and KTX2. DDS is the
default (section 3.2).

Non-goals

Decided 2026-12-09 (DECISIONS):

- No web image delivery. Paparazzi does not store or serve images to
  browsers; that is Cloudflare Images' job. A small preview of a result
  (roadmap v2, M6) is a download, not a delivery service.
- No Resonite variant files. Paparazzi can produce the same compressed
  data and a "Resonite-like" preset, but not the variant files, MeshX
  meshes or anything only Resonite's cloud makes
  (`docs/research/cloudflare-and-asset-variants.md`).
- No shader work (compiling or shipping shader variants).
- No general image editing. Preparing a texture (resize, pad to a power
  of two, swizzle, normal-map layout; roadmap v2, M4) is in scope; colour
  edits, overlays and the like are not.

- [?] Still candidates: no texture preview in the browser, no self-hosted
  deployment, no Void managed platform deployment, no compression of 3D
  (volume) textures, no jobs longer than the job time limit (section 8),
  no HEIC input for now (`docs/TODO.md`).

## 1.1 Vocabulary

[STACK] Theme words live in UI copy and docs only. Code uses plain names.

| Theme word | Code name   | Meaning                                |
| ---------- | ----------- | -------------------------------------- |
| paparazzi  | (repo name) | The product                            |
| the beast  | `converter` | The sandbox image that holds the tools |
| a shoot    | `job`       | One conversion request                 |
| a print    | `output`    | One finished texture file              |

## 1.2 License

The repo is AGPL-3.0 (`LICENSE.md`). Permissive, LGPL and GPL-2.0-or-later
or GPL-3.0 tools are compatible, especially as separate processes. Only
GPL-2.0-only code would be a problem. License table in section 11.

## 2. Tools: one per area of expertise

Every job goes to the tool that is best at that kind of work. The choice is
a routing table in code (section 3.3), not a choice of container.

| Tool    | Best at                                                                 | Version                          |
| ------- | ----------------------------------------------------------------------- | -------------------------------- |
| ctt     | SDR textures, every BC format incl. BC6H, ETC/EAC, ASTC LDR, DDS + KTX2 | `0.6.1` [CTT]                    |
| basisu  | HDR into ASTC (4x4 and 6x6), Basis Universal KTX2 outputs               | `2.50.0`, pinned commit [BASISU] |
| libvips | Animated GIF/WebP, AVIF; slicing and flipping                           | Debian trixie `8.16.1` [OK]      |
| djxl    | JPEG XL decoding (libvips's JXL loader is blocked, see 2.3)             | Debian trixie `libjxl-tools`     |

Opt-in extras, used only if a user asks: crunch (.crn) and xz (LZMA).

Dropped: sharp, bmp-js, bcn-encdec-wasm, a pure npm approach.

### 2.1 ctt facts [CTT]

- Repo https://github.com/cwfitzgerald/ctt, v0.6.1, 2026-10-28. Young
  (first release 2026-03-09, one main author). 0.6.1 fixes an etcpak crash
  on CPUs without AVX2.
- Picks SIMD code at run time, with no flag to fix it: fearless_simd levels
  (AVX-512 or AVX2 and lower) and ISPC kernels for sse2, sse4, avx2 and avx512skx.
  BC7 (bc7e) and 16-bit or float outputs from 8-bit sources differ slightly between an
  AVX2 and an AVX-512 CPU, each deterministic (2026-12-11,
  `docs/research/golden-cpu-dispatch.md`).
- Reads PNG (8 and 16 bit), JPG, TIFF, BMP, WebP, GIF, EXR, Radiance HDR,
  and uncompressed DDS and KTX2, detected from bytes. Animated or multi-page
  files give only the first frame. Tested 2026-11-06 in the image: TGA fails
  ("format could not be determined"; ctt-cli uses `image::load_from_memory`,
  which cannot detect TGA), and block-compressed DDS or KTX2 inputs fail
  ("passthrough: input format ... does not match target"). Upstream drafts
  in `docs/ISSUES.md`.
- Format names (`-f`), optionally with an encoder prefix (`intel_bc7`):
  - `bc1` `bc2` `bc3` `bc4` `bc4s` `bc5` `bc5s` `bc6h` `bc6hsf` `bc7`
  - `etc1` (= `etc2_rgb`), `etc2_rgba1` (punch-through), `etc2_rgba`,
    `eac_r`, `eac_rg`
  - `astc_WxH` for exactly 4x4, 5x4, 5x5, 6x5, 6x6, 8x5, 8x6, 8x8, 10x5,
    10x6, 10x8, 10x10, 12x10, 12x12. LDR only: there is no ASTC HDR.
  - Uncompressed by WebGPU or Vulkan name (`rgba8unorm`, `rgba16float`, ...).
- Encoders: bc7enc-rdo, Basis bc7f, Intel ISPC, etcpak, AMD Compressonator,
  ARM astcenc. `bc6hsf` is AMD only.
- Flags:
  - `-c, --container dds|ktx2` (else from the output extension)
  - `--quality ultra-fast|very-fast|fast|basic|slow|very-slow`, default
    `basic`
  - `--mipmap`, `--mipmap-count N`, `--mipmap-filter
    nearest|triangle|catmull-rom|gaussian|lanczos3` (default `triangle`)
  - `--input-color-space`, `--output-color-space` (`srgb|linear`),
    `--input-alpha`, `--output-alpha` (`straight|premultiplied|opaque`),
    `--allow-discarding-alpha`
  - `--swizzle` with four characters from `rgba01`
  - `--cubemap`, `--cubemap-layout cross|strip|equirectangular`,
    `--cubemap-face-size N`, `--equirectangular-front
    pos-z|neg-z|pos-x|neg-x` (default `pos-z`, matches Filament's cmgen;
    `pos-x` with `--equirectangular-mirror` matches three.js and the glTF
    IBL sampler)
  - `--volume` (passthrough only), `-t, --threads N` (0 = all cores)
  - `--zstd[=N]` (default level 3) or `--zlib[=N]` (default 6), KTX2 only
  - `--<encoder>-opts "k=v;k=v"`, `--list-encoders`, `--help-encoder NAME`
  - No flip or orientation flag, no normal-map flag.
- Mipmaps are filtered in linear light, premultiplied, for sRGB inputs.
- Partial edge blocks are rounded up to whole blocks.
- KTX2: color space and premultiplied alpha in the data format descriptor;
  only `KTXwriter` is written, no `KTXorientation`.
- DDS: DX10 header, cubemap flags, array layers. No ETC, EAC or ASTC.
- Build: `cargo install ctt-cli@0.6.1 --locked`, Rust 1.90, C++ compiler.
- License: MIT or Apache-2.0 or Zlib.

### 2.2 basisu facts [BASISU]

- Repo https://github.com/BinomialLLC/basis_universal, tool version
  `2.50.0`. Pin a commit.
- Reads PNG, TGA, JPG, QOI, DDS (LDR and HDR), EXR (TinyEXR, not every EXR
  compression mode), Radiance HDR. No WebP, GIF or BMP.
- HDR modes:
  - `-hdr` (UASTC HDR 4x4, default for HDR input): standard
    `ASTC_4x4_SFLOAT` data. `-uastc_level 0..4` (default 1 for HDR),
    `-hdr_uber_mode`, `-hdr_ultra_quant`, `-hdr_favor_astc`.
  - `-hdr_6x6`: standard ASTC HDR 6x6, `-hdr_6x6_level 0..12` (default 2,
    above 10 is extremely slow), `-quality` or `-lambda`. RGB only.
  - `-hdr_6x6i`: UASTC HDR 6x6 intermediate, transcoded on device.
  - `-rec_2020` marks Rec. 2020 input in the KTX2 DFD.
- KTX2 is the default output, zstd on by default
  (`-ktx2_zstandard_level`, default 6); `-ktx2_no_zstandard` turns it off.
- DDS output (`-dds`) is LDR only. BC6H only by transcoding a KTX2. So
  BC6H stays with ctt.
- LDR modes: ETC1S, UASTC LDR 4x4, ASTC LDR and XUASTC LDR at all 14 block
  sizes. `-quality 1..100`, `-effort 0..10`, `-linear`, `-srgb`,
  `-normal_map`.
- Mipmaps: `-mipmap`, `-mip_filter` (default `kaiser`). HDR mip behaviour
  not documented.
- Cubemaps: `-cubemap`, six same-size square images in X+, X-, Y+, Y-, Z+,
  Z- order. No cross, strip or panorama layouts.
- Threads: `-max_threads N`. Build: CMake, C++17, optional
  `-DBASISU_SSE=TRUE`.
- License: Apache-2.0 (bundles Wuffs, TinyEXR, tiny_dds, Zstd).

### 2.3 libvips facts

- Debian trixie `libvips-tools` 8.16.1. [OK]
- Animated and multi-page images load as one tall strip with `[n=-1]`;
  `page-height` and `n-pages` give the layout. [OK]
- AVIF decodes through libheif with dav1d. Debian's `libheif1` also pulls
  in the HEIC decoder (libde265); we do not route HEIC to it (section 3.1).
  [OK]
- No EXR saver. Radiance `.hdr` save exists. [OK]
- Safety: `VIPS_BLOCK_UNTRUSTED=1` blocks loaders marked untrusted
  (`vips -l` lists them). [OK] Checked in our image (2026-11-05): GIF,
  WebP and HEIF/AVIF stay open. Blocked: JPEG XL, PDF, SVG, ImageMagick,
  JPEG 2000, OpenEXR, Radiance, FITS, MAT, PPM, CSV, raw. The vips CLI
  cannot unblock a single loader, so JPEG XL goes through `djxl` instead
  (decision in `docs/DECISIONS.md`; revisit if libvips marks its JXL
  loader trusted). EXR and Radiance are read by ctt and basisu, so their
  block does not matter. The Radiance saver is not blocked.
- Debian's package pulls in many libraries (poppler, ImageMagick and
  more). Install with `--no-install-recommends`, which also keeps out the
  GPL x265 plugin. Build a minimal libvips only if image size hurts.
- License: LGPL-2.1-or-later. [OK]

## 3. Inputs, outputs and routing

### 3.1 Inputs

- SDR stills: PNG, JPG, TIFF, BMP, static GIF, static WebP
- Animated GIF and WebP
- AVIF (through libvips), JPEG XL (through djxl)
- HDR: EXR, Radiance HDR
- Existing uncompressed DDS and KTX2 files (ctt re-encodes them).
  Block-compressed ones (BC, ETC, ASTC, Basis Universal) are rejected at
  upload completion: ctt 0.6.1 cannot decode them (2.1).
- Cubemaps: 4x3 or 3x4 cross, 6x1 strip, equirectangular panorama, or six
  separate faces
- Not accepted for now: HEIC (research item in `docs/TODO.md`) and TGA (no
  tool in the image reads it, 2.1). Both are recognised and rejected at
  upload completion with a clear message. TGA has no signature, so it is
  only recognised when the file name ends in `.tga` and the header passes
  a strict check (DECISIONS 2026-11-06).
- Size: uploads go to R2 in parts, so there is no request-size limit on
  inputs (section 7). The limit on getting a file into the sandbox is in
  section 5.4.

### 3.2 Outputs

- BC1 to BC7, BC4/BC5 signed and unsigned, BC6H signed and unsigned
- ASTC LDR at all 14 block sizes
- ASTC HDR 4x4 and 6x6 (basisu)
- ETC1 / ETC2 RGB, ETC2 RGBA, EAC R and RG. ETC2 RGB A1 (punch-through)
  is not offered: ctt 0.6.1 has no encoder for it (tested 2026-11-06).
- Basis Universal KTX2 (opt-in): ETC1S, UASTC LDR, XUASTC LDR, UASTC HDR 6x6
  intermediate
- Uncompressed formats (for example `rgba16float`)
- Opt-in extras: Crunch (.crn, DXT family only), LZMA wrapper

Container rules

- **Default container: DDS.**
- BC and uncompressed formats: DDS or KTX2.
- ASTC (LDR and HDR), ETC, EAC and Basis Universal: KTX2 only. If the
  caller leaves `container` out for one of these, we use KTX2 and say so in
  the job response (`container: "ktx2"`, with a note). If the caller asks
  for DDS explicitly, validation rejects it and suggests KTX2.
- KTX2 supercompression: none, zstd or zlib (ctt); none or zstd (basisu,
  where we pass `-ktx2_no_zstandard` for none).
- LZMA (`compression: "lzma"`, M5) is a separate last step on the finished
  file, never inside KTX2: a standard `.lzma` file from `xz --format=lzma` at
  preset 6, named `<job>.dds.lzma` or `<job>.ktx2.lzma`. It is a compressed
  binary that must be decompressed before use. No engine is claimed to load it.

### 3.3 Routing table

| Input                        | Output                     | Chain                                 |
| ---------------------------- | -------------------------- | ------------------------------------- |
| SDR still                    | any BC, ETC, EAC, ASTC LDR | ctt                                   |
| SDR still                    | Basis Universal LDR        | basisu                                |
| SDR still                    | BC6H, ASTC HDR, UASTC HDR  | rejected (section 3.4)                |
| Animated GIF or WebP         | any SDR format             | libvips (frames to PNG), then ctt     |
| AVIF                         | any SDR format             | libvips (to PNG), then ctt            |
| JPEG XL                      | any SDR format             | djxl (to PNG), then ctt               |
| EXR or HDR                   | BC6H (DDS or KTX2)         | ctt                                   |
| EXR or HDR                   | ASTC HDR 4x4 or 6x6        | basisu                                |
| EXR or HDR                   | UASTC HDR 6x6 intermediate | basisu                                |
| HDR cross, strip or panorama | ASTC HDR                   | ctt (float cubemap), splitter, basisu |
| Uncompressed DDS or KTX2     | any format ctt writes      | ctt                                   |
| any output, opt-in           | LZMA                       | xz after the main chain               |
| any output, later opt-in     | Crunch (deferred)          | not built                             |

HDR cubemaps for basisu: basisu takes six separate 2D faces and rejects a
cubemap DDS ("Unsupported DDS texture type", tested 2026-11-05). libvips
cannot help either (no DDS loader, Radiance loader blocked). So the chain is:

1. ctt projects the panorama, cross or strip into an uncompressed
   `rgba16float` cubemap DDS (`cube.dds`).
2. Our splitter (`container/tools/split-cubemap-dds.ts`, run with the
   image's Node) cuts it into six 2D DDS files, `face_0.dds` to `face_5.dds`
   in +X, -X, +Y, -Y, +Z, -Z order. It only rewrites headers and copies
   bytes; it accepts one cube, one mip level, half or full float, and
   rejects anything else.
3. basisu encodes the six faces with `-cubemap` into one KTX2 cubemap.

Tested 2026-11-06: a 1k panorama gives a 256x256 ASTC HDR 6x6 cubemap with
6 faces and 9 mip levels. Six separate HDR face files from the caller skip
steps 1 and 2.

Animated inputs: `frames: "array" | "first"`, **default `array`**: a 2D
texture array with one layer per frame (libvips writes the frames, ctt
takes them as several inputs). Frame cap: 256 frames, the array size
Vulkan and OpenGL ES 3.0 guarantee on all hardware (decided 2026-11-06).

Static GIF and WebP go to ctt directly. The sniffer reads WebP's VP8X
animation flag; GIF is always probed with `vipsheader -f n-pages` (a static
WebP has no `n-pages` field, so it must not be probed).

Orientation: no tool has a flip option. `flipY: true` adds `vips flip` at
the start of the chain. Default: no flip, top-left origin. Only for
sources libvips can read in the image (PNG, JPEG, TIFF, GIF, WebP, AVIF,
and JPEG XL after djxl); EXR, Radiance, BMP, DDS and KTX2 are rejected.

Prepare step (M4): when the request has `maxSize`, `width` and `height`, or
`powerOfTwo`, libvips resizes each decoded file after decoding and before the
flip, and ctt or basisu encodes the resized files. The sources are the same
as for `flipY`. HDR sources are rejected (DECISIONS 2026-12-09). The flow
for one file:

```mermaid
flowchart LR
  A[decoded file] --> B{maxSize or box?}
  B -- yes --> C[vips thumbnail]
  B -- no --> D
  C --> D{powerOfTwo?}
  D -- stretch --> E[vips thumbnail to the rounded size]
  D -- pad --> F[vips thumbnail if too big, then vips embed]
  D -- none --> G[flip, then encode]
  E --> G
  F --> G
```

### 3.4 Conversion options we expose

- `usage: "color" | "normal" | "mask" | "hdr"` (default `color`) picks the
  format when `format` is left out, whatever the container (decided
  2026-11-06, DECISIONS): color BC7, normal BC5, mask BC4, hdr BC6H (needs
  an HDR source). normal and mask also read the source as linear. Callers
  who want ASTC or ETC name the format.
- `mipFilter` reaches ctt only in effect: basisu ignores `-mip_filter` for HDR
  and always uses a 2x2 box (tested 2026-12-10).
- HDR outputs (BC6H, ASTC HDR, UASTC HDR) from SDR sources are **rejected**
  at submit. basisu could upconvert SDR to HDR, but we do not offer it now.
- `container`, `format`, `quality` (default `normal`), `mipmaps` (default
  on, full chain), `mipFilter` (`triangle`, `catmull-rom`, `gaussian`,
  `lanczos3`; mapped to basisu's tent, catmullrom, gaussian, lanczos3),
  `colorSpace` (how ctt reads the source), `alpha` (ctt's output alpha
  mode), `supercompression` (default `none` for every tool), `frames`,
  `cubemap` (`cross`, `strip` or `panorama`, explicit, never guessed),
  `flipY`, and the prepare options below. The live list is `GET /api/formats`.
- Prepare options (M4, decided 2026-12-11). Sizes are whole numbers from 1 to
  16384 (`MAX_TARGET_DIMENSION`), and the prepared image may have at most
  8192 x 8192 pixels (`MAX_TARGET_PIXELS`), both in `server/services/plan/limits.ts`.
  - `maxSize`: the longest side. It only shrinks. Not with `width` or `height`.
  - `width` and `height`, always together, with `fit`: `contain` (default,
    keeps the shape, so a side may come out smaller), `cover` (keeps the
    shape, fills the box, crops the centre) or `fill` (stretches). May enlarge.
  - `powerOfTwo`: `none` (default), `up`, `down` or `nearest` (a tie goes up),
    applied to each side after any resize, with `powerOfTwoMethod` `stretch`
    (default) or `pad`. `pad` keeps the shape, centres the image on a
    transparent canvas (black when there is no alpha) and shrinks it only if
    it does not fit.
  - Colour is resized in linear light (`vips thumbnail --linear`). When the
    output is read as linear (`colorSpace: "linear"`, which `normal` and
    `mask` set), the resize works on the stored values instead.
  - A panorama cubemap may use `maxSize`, but not a box or `powerOfTwo`, which
    would change the picture's shape. Cross and strip cubemaps may use none of
    them: a resize might leave a size that does not divide into six faces.
  - When the job resizes, the measured source may have at most 4 x 8192 x 8192
    pixels (`MAX_SOURCE_PIXELS`, all animation frames together), checked before
    any decoding, because a small file can decode to a huge image. The cost
    check also adds decoding and resizing time for the source.
  - The BC odd-size warning still applies to the result; nothing is padded
    to a multiple of 4.
- Channel and cubemap options (M4 slice 2, decided 2026-12-11).
  - `swizzle`: exactly four characters from `rgba01`, one per output channel in
    the order red, green, blue, alpha. `r`, `g`, `b` and `a` copy that source
    channel, `0` and `1` write a constant. ctt formats that store four channels only (not BC4, BC5, BC6H, EAC, ETC1, ETC2 RGB or the one to three channel uncompressed formats). Passed as
    `--swizzle` with `--input-alpha opaque`, because ctt otherwise divides the
    colour by a swizzled-in alpha (measured, DECISIONS 2026-12-11), so the
    channels are written as given. For the same reason `alpha` cannot be
    combined with a swizzle.
  - `normalLayout`, only with `usage: "normal"`: `rg` (default, BC5) or `bc3nm`
    (BC3 with red moved to alpha, green copied to blue and red cleared, which
    is the swizzle `0ggr`). `bc3nm` fixes the format to `bc3` and cannot be
    combined with `swizzle` or `alpha`. It is only the channel layout; the
    Resonite `IsNormalMap` flag and variant files are not made.
  - `cubemapFaceSize`, only with cubemap `panorama`: the edge of each face in
    pixels, 1 to 2364 (`MAX_CUBEMAP_FACE_SIZE`, so the six float faces of the projection stay within 512 MiB, and six faces within
    `MAX_TARGET_PIXELS`). Passed as `--cubemap-face-size`, also to the float
    cubemap made before basisu. Default: a quarter of the panorama's width,
    rounded down. The cost check uses six faces of the size ctt will make, not
    the panorama's pixels, and fails the job when the default would pass 2364
    (a panorama 9460 pixels wide or more): set `cubemapFaceSize` or `maxSize`.
  - Resize options on EXR and Radiance sources stay rejected: ctt has no way
    to start a texture at a lower mip level (DECISIONS 2026-12-11).
- `compression` (M5): `none` (default) or `lzma` (section 3.2).
- Presets (M5, `server/services/plan/presets.ts`, `GET /api/presets`): `preset` on
  an output fills in fields the caller left out. An explicit option always
  wins, and a value that cannot apply to the source or format is left out, so
  a preset does not turn a valid request into an error. All three use BC7
  (colour), BC5 (normal), BC4 (mask) and BC6H (HDR), with mipmaps. With no
  `usage` named, an HDR source gets `hdr`, so BC6H. Unity's page does not say
  whether BC6H imports upside down, and an HDR source cannot be flipped here.

  | Preset     | Container | Also                                                               |
  | ---------- | --------- | ------------------------------------------------------------------ |
  | `unity`    | DDS       | `flipY` for BC7 (not cubemaps, and only sources libvips can flip)  |
  | `godot`    | DDS       | nothing                                                            |
  | `web-ktx2` | KTX2      | zstd; `maxSize` 2048 (not cubemaps or HDR); an ASTC 4x4 phone file |
  - `unity`: Unity's importer reference says "BC7 data cannot be flipped on
    import" and that Unity imports it upside down, and that DDS import covers
    2D textures and cubemaps but not arrays [UNITY-IHV]. Not tried in Unity.
  - `godot`: Godot loads the mipmaps of a DDS file as they are. Not tried in
    Godot.
  - `web-ktx2`: three.js `KTX2Loader` reads raw BC7 and zstd, not zlib
    [THREE-KTX2]. BC formats suit desktop GPUs, not most phones. 2048 is the
    smallest `MAX_TEXTURE_SIZE` WebGL 2 allows.
  - `web-ktx2` phone file: when the output names no `format`, no
    `normalLayout` and not `container: "dds"`, the job also writes ASTC 4x4
    with the same settings, straight after the desktop file, for colour,
    normal and mask. So `[{ "preset": "web-ktx2" }]` gives two files and the
    first one, the BC file, is what `/result` serves. HDR gets no phone file.
    three.js reads raw ASTC 4x4 [THREE-KTX2], but WebGL guarantees no
    compressed format [MDN-WEBGL], so a loader must check for the ASTC
    extension and very old phones have none. The phone file is never LZMA compressed,
    whatever the output asks, because no web loader reads that. A normal map's
    phone file keeps the source's channels as they are, while BC5 keeps only
    red and green. Nothing computes Z: it is there only if the source holds it.
    Not tried on a phone.
  - A `resonite-like` definition exists (BC3, BC3nm normals, BC4, BC6H, DDS)
    but is refused and unlisted until the Operator has tested DDS import in
    Resonite. Paparazzi does not make Resonite variant files.

- `quality` mapping (measured locally in M0 and on Cloudflare in M1b; kept
  as is, see below):

  | Ours     | ctt `--quality` | basisu SDR `-effort` | basisu `-hdr_6x6_level` | basisu `-uastc_level` |
  | -------- | --------------- | -------------------- | ----------------------- | --------------------- |
  | `fast`   | `fast`          | 1                    | 0                       | 0                     |
  | `normal` | `basic`         | 3                    | 2                       | 1                     |
  | `high`   | `slow`          | 6                    | 5                       | 3                     |

  Not every ctt encoder has levels (checked 2026-12-13, ctt 0.6.1). At `high`,
  bc1, bc4 and bc5 are asked for as `amd_bc1`, `amd_bc4` and `amd_bc5`, because the
  default Intel encoder writes the same bytes at every level. bc3, bc4s, bc5s,
  etc2_rgba, eac_r, eac_rg and uncompressed formats ignore `fast` and `high`, and
  bc1, bc2, bc4 and bc5 ignore `fast`; those jobs get a warning.

- Signed formats (bc4s, bc5s): the source's 0..1 is stored as -1..1. The encoder's
  input is decoded to rgba32float, red and green become value * 2 - 1, and ctt encodes
  that copy. A source that already holds negative red or green in a pixel that is
  not fully transparent is stored as it is; float sources follow the same rule.

  Measured 2026-11-05 with `scripts/smoke-image.ts` on a 16-CPU desktop
  (milliseconds per tool step; a `standard-4` sandbox has 4 vCPUs, so expect
  up to about 4x longer):

  | Case                                  | fast | normal | high  |
  | ------------------------------------- | ---- | ------ | ----- |
  | PNG 2k to BC7 DDS (ctt)               | 321  | 381    | 356   |
  | PNG 4k to BC7 DDS (ctt)               | 1018 | 1040   | 1201  |
  | PNG 2k to ASTC 6x6 KTX2 (ctt)         | 345  | 521    | 1499  |
  | Normal map 2k to BC5 DDS (ctt)        | 270  | 283    | 285   |
  | EXR 2k to BC6H DDS (ctt)              | 307  | 325    | 447   |
  | EXR 2k to ASTC HDR 4x4 KTX2 (basisu)  | 758  | 1362   | 4754  |
  | EXR 2k to ASTC HDR 6x6 KTX2 (basisu)  | 1570 | 1634   | 1748  |
  | EXR 2k panorama to BC6H cubemap (ctt) | 342  | 322    | 387   |
  | Animated WebP, 4 frames, to BC7 array | ~950 | ~1100  | ~1000 |
  | JPEG XL 2k to BC7 DDS (djxl, ctt)     | 662  | 695    | 676   |

  Production is slower than these local numbers. Measured 2026-11-07 on
  Cloudflare `standard-4` sandboxes with `scripts/bench-production.ts`
  (encoder milliseconds per megapixel of input, mip chain included, three
  jobs at a time; sky EXR 4096x2048 and 8192x4096, brick PNG 4096x4096):

  | Format (tool)          | Input  | fast | normal | high  |
  | ---------------------- | ------ | ---- | ------ | ----- |
  | ASTC HDR 4x4 (basisu)  | EXR 4k | 781  | 2351   | 9205  |
  | ASTC HDR 4x4 (basisu)  | EXR 8k | 736  | 2223   | 10334 |
  | ASTC HDR 6x6 (basisu)  | EXR 4k | 1786 | 1543   | 1540  |
  | ASTC HDR 6x6 (basisu)  | EXR 8k | 1764 | 1938   | 1500  |
  | UASTC HDR 6x6 (basisu) | EXR 4k | 1697 | 1409   | 2011  |
  | UASTC HDR 6x6 (basisu) | EXR 8k | 1418 | 1368   | 1469  |
  | BC6H (ctt)             | EXR 4k | 231  | 311    | 640   |
  | BC6H (ctt)             | EXR 8k | 152  | 266    | 589   |
  | BC7 (ctt)              | PNG 4k | 145  | 103    | 195   |
  | BC1 (ctt)              | PNG 4k | 87   | 91     | 72    |
  | ASTC 4x4 (ctt)         | PNG 4k | 218  | 450    | 1369  |
  | ASTC 6x6 (ctt)         | PNG 4k | 146  | 269    | 1073  |
  | ASTC 12x12 (ctt)       | PNG 4k | 118  | 163    | 919   |
  | ETC2 RGBA (ctt)        | PNG 4k | 91   | 93     | 92    |
  | BC7 (ctt)              | PNG 8k |      | 130    |       |
  | ASTC 4x4 (ctt)         | PNG 8k |      | 280    |       |
  | RGBA8 unorm (ctt)      | PNG 4k | 101  |        |       |
  | RGBA16 float (ctt)     | PNG 4k | 148  |        |       |
  | RGBA32 float (ctt)     | PNG 4k | 205  |        |       |

  The BC1 row above is the Intel encoder. Since 2026-12-13 `high` BC1, BC4 and BC5
  use the AMD encoder, costed at 300 ms per megapixel from a desktop measurement.

  Cost per megapixel is about the same at 4k and 8k, so the cost check
  (section 8, `server/services/plan/cost.ts`) multiplies pixels by these figures
  (slowest case per group plus about 10%). The slowest case, `high` ASTC HDR
  4x4 on the 8k EXR, took 347 s of basisu time. With 10 minutes allowed for
  encoding, that format and level fits up to about 52 megapixels (for example
  7200x7200). `-hdr_6x6_level` barely changes the time, so `high` could go
  higher; revisit with image quality numbers in M2.

  LZMA is costed on top, from the most bytes the written texture can have
  (bytes per pixel of the format, plus a third for mipmaps) at 900 ms per MiB
  (`LZMA_MS_PER_MEBIBYTE`). That is 2.5 times the 357 ms per MiB measured on a
  desktop for a 16 MiB BC7 file (2026-12-12). `standard-4` measured 535 to
  653 ms per MiB on 16 to 85 MiB BC7 files (version bdfd9195, 2026-12-12).

  A job with several outputs adds up the estimate of each, adds the time to
  copy them all out (120 ms per MiB, `COPY_OUT_MS_PER_MEBIBYTE`), and fails
  before encoding when the sum passes the limit. All files of one job may hold
  at most 5 GiB minus 5 MiB together (`MAX_JOB_OUTPUT_BYTES`), checked on the
  estimate and again on the real sizes before each copy.

- Per-encoder knobs are not exposed in v1.

## 4. Containers: one image holds all three tools

Decision: one sandbox image with ctt, basisu and libvips.

- The tools barely split: two self-contained binaries and one Debian
  package.
- Void supports one `sandbox` block per app, so one image per app. [VOID]
- Chains (libvips then ctt, ctt then basisu) run in the same sandbox.

When to split (record in DECISIONS.md if it happens): conflicting system
libraries, image size slowing cold starts, a tool needing network access,
or SDR jobs fitting a cheaper size. `lite` (1/16 vCPU, 256 MiB) is too
small; the realistic smaller size is `standard-1` or `standard-2`. [CF]
If we split, the line is SDR (ctt plus libvips) and HDR (basisu plus ctt).

## 5. Converter: Void Sandbox ("the beast")

A Sandbox is a Cloudflare Container managed through a Durable Object,
driven from Worker code with `getSandbox()` from `void/sandbox`. [VOID]
The `@cloudflare/sandbox` SDK and image are Apache-2.0. [OK]

### 5.1 How a job uses a sandbox

- One sandbox per job, ID `job-<jobId>`. `getSandbox()` starts nothing; the
  first command or file operation does. [VOID]
- Inputs: from the uploads bucket into the sandbox (section 5.4).
- Work: each step is `sandbox.run([tool, ...args], { signal })`. Never
  `['sh', '-c', ...]`. [VOID]
- Outputs: from the sandbox into the outputs bucket (section 5.4).
- Cleanup: `sandbox.destroy()` in a `finally` block.

Routing and argument building

- A plain function (`server/services/plan/routing.ts`) turns a resolved job into
  steps `{ tool, args: string[] }`. No I/O, unit tested against every row
  of the routing table.
- Input type is sniffed from the first 256 bytes in R2 (a ranged `get`)
  when the upload completes (`server/services/uploads/sniff.ts`), and stored on the
  upload row with its dynamic range and whether it may be animated.

Options per sandbox [VOID]

- `enableInternet: false`. `inactivityTimeoutMs` default 10 minutes.
- ctt `-t 0` and basisu default threading use all vCPUs.

### 5.2 Image

- `void.config.ts`: `sandbox: { image: './container/Dockerfile',
  instanceType: 'standard-4' }`. [VOID]
- `container/Dockerfile`, three stages:
  - Rust 1.90+: `cargo install ctt-cli@0.6.1 --locked`.
  - C++17 + CMake: basisu at a pinned commit, with `-DBASISU_SSE=TRUE`. M0
    found SSE 4.1 and AVX2 on a Cloudflare host (2026-11-06, section 11);
    outputs are unchanged by the option (DECISIONS). [CF]
  - Runtime `FROM node:26.12.1-trixie-slim`:
    `apt-get install --no-install-recommends libvips-tools libjxl-tools xz-utils`, the
    two binaries, the Sandbox helper, `ENV VIPS_BLOCK_UNTRUSTED=1`.
- Sandbox helper, matching `node_modules/void/sandbox.Dockerfile` at Void 1.14.0: [VOID]
  ```dockerfile
  COPY --from=docker.io/cloudflare/sandbox:1.0.3 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
  WORKDIR /workspace
  CMD ["sleep", "infinity"]
  ```
- Image size limit equals the instance disk (20 GB on `standard-4`);
  50 GB image storage per account. [CF]
- Platform: linux/amd64 only. [OK]

### 5.3 Size and plan

| Type       | vCPU | Memory  | Disk  |
| ---------- | ---- | ------- | ----- |
| lite       | 1/16 | 256 MiB | 2 GB  |
| basic      | 1/4  | 1 GiB   | 4 GB  |
| standard-1 | 1/2  | 4 GiB   | 8 GB  |
| standard-2 | 1    | 6 GiB   | 12 GB |
| standard-3 | 2    | 8 GiB   | 16 GB |
| standard-4 | 4    | 12 GiB  | 20 GB |

- [CF] Account defaults (adjustable): 1,500 concurrent vCPU, so up to 375
  `standard-4` sandboxes at once.
- Requires Workers Paid and Containers access. Requires Docker locally and
  in CI. Commit `void.lock.json`. [VOID]
- Memory is billed while a sandbox exists, even idle, so destroy promptly.
  Full cost figures are in section 12.

### 5.4 Moving files between R2 and the sandbox

Problem: requests from a Worker to a Durable Object or Container carry at
most 100 MiB of body by default. [CF] Streamed `sandbox.files.writeFile` and
`readFile` are not capped by it: a 150 MiB file went both ways on the deployed
Worker (2026-11-06; write 12.3 s, read 8.9 s, zero-filled data, so real files
may move more slowly if the transport compresses).

Decided 2026-11-06: option B. Option A does not work through Void 1.4.0's
API (below); revisit when Void supports mounts (`docs/ISSUES.md`). Void 1.14.0's
`SandboxClient` type still has no mount operation (checked 2026-12-10).

Option A, not available through Void today: mount R2 in the sandbox. [CF]

- The Sandbox SDK's `S3Mount` mounts one bucket prefix as a directory with
  `s3fs`. It works with `enableInternet: false`: the sandbox gets placeholder
  credentials, and an `S3Gateway` in the Worker checks bucket, prefix and
  access mode, then signs each request.
- We would mount `uploads/<jobId>/` read-only and `outputs/<jobId>/`
  read-write. Tools read and write files there directly. No size cap.
- Needs: `fuse3` and `s3fs` in the image (removed 2026-11-06, add back
  if this option returns), an R2 API token (S3 access key
  pair) as Worker secrets, and the Worker exporting `S3Gateway` from
  `@cloudflare/sandbox`.
- Checked in M0 (Void 1.4.0): `S3Mount` runs inside the sandbox's Durable
  Object on its container handle. Void's client has no mount operation, the
  handle is a protected field of Void's generated `SandboxV1` class, and Void
  documents no way to export `S3Gateway` from the Worker. `void/sandbox`
  re-exports both classes, but nothing can call them in the right place.
- Caveats: renames and locks do not behave like a local disk, so tools
  write to local `/workspace` and we copy the finished file onto the mount.

Option B, used: the Worker streams files.

- `writeFile` from `UPLOADS.get().body`, `readFile().body` into
  `OUTPUTS.put()`. [VOID]
- No 100 MiB cap: streamed `writeFile` and `readFile` moved 150 MiB each
  way in M0, so chunked writes are not needed.
- Outputs are streamed into R2 with one `put` (M1b): the Worker reads the
  file's size with `sandbox.files.stat`, then pipes `readFile().body`
  through a `FixedLengthStream` of that size, because R2 needs the length of
  a stream up front. One `put` takes up to 5 GiB minus 5 MiB [CF], far above
  any output we make, so multipart is not needed; larger outputs fail clearly.
  Checked on production 2026-11-07 with outputs of 85, 171 and 341 MiB, the
  last two over the 128 MB isolate memory limit that buffering would hit.

Errors

- `SandboxLimitError` (extends `UsageLimit`): catch it in the consumer and
  `msg.retry({ delaySeconds })`. [VOID]
- A non-zero exit code from any step fails the job. Store the step, exit
  code and trimmed stderr; tool warnings go to the job record.
- A BC output whose width or height is not a multiple of 4 succeeds with a
  warning (`warnings` on the job view and `get_result`). The size is read from
  the written file; nothing is padded or resized.
- An output without alpha (bc1, one to three channel formats, basisu HDR) from
  a source that is not opaque succeeds with a warning.
- Colour under alpha 0 is kept in every mip level and through resizing.
  ctt would black it out, so where the source has such pixels ctt encodes a
  float copy with a tiny alpha in their place (`server/services/plan/alpha.ts`).
  `alpha` `opaque` and `premultiplied` outputs multiply colour by alpha instead.

## 6. Cloudflare infrastructure

[STACK] One Void app in native app mode.

| Piece                      | How                                                   | Status     |
| -------------------------- | ----------------------------------------------------- | ---------- |
| HTTP API                   | Void `routes/` (Hono 4.13.13)                         | [STACK]    |
| MCP server                 | Stateless route, `@modelcontextprotocol/server` 2.3.1 | [STACK]    |
| Business logic             | `server/services/*` only                              | [STACK]    |
| Job status, uploads, usage | D1 + Drizzle via `void/db`                            | [STACK]    |
| Uploads bucket             | R2 `paparazzi-uploads`, binding `UPLOADS`             | [VOID][CF] |
| Outputs bucket             | R2 `paparazzi-outputs`, binding `OUTPUTS`             | [VOID][CF] |
| Job intake and driver      | Void `queues/` consumer, one message per job          | [VOID]     |
| Converter                  | Void Sandbox, one image, three tools                  | [VOID]     |
| Sweeper                    | Void `crons/`: stuck jobs, stale upload rows          | [VOID]     |
| Dashboard (optional)       | Svelte 5 pages for API keys, job list, usage          | [STACK]    |

### 6.1 R2 buckets

Two buckets, so each gets its own lifecycle rules and nothing a client
uploads can be mistaken for an output.

| Bucket              | Holds                                  | Lifecycle rules (decided 2026-11-07)                                |
| ------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| `paparazzi-uploads` | Source files, `uploads/<uploadId>/...` | delete after 2 days; abort incomplete multipart uploads after 1 day |
| `paparazzi-outputs` | Results and logs, `jobs/<jobId>/...`   | delete after 7 days                                                 |

- Bindings: declare both under `cloudflare.r2_buckets` in `void.config.ts`
  and wrap each with `createStorage(env.UPLOADS)` /
  `createStorage(env.OUTPUTS)` from `void/storage`. [VOID]
- Lifecycle rules: delete by age and prefix, and abort incomplete multipart
  uploads, are supported. Day granularity; objects go within about 24 hours
  of expiry. New buckets already abort multipart uploads after 7 days. Set
  with `wrangler r2 bucket lifecycle set <bucket> --file <file>` and commit
  the rule files under `infra/r2/`. [CF]
- Expiry is also checked on use (M6): an upload or result past its period is refused
  by inspect, preview, download and signed links even before the sweeper marks it
  `expired`. Previews are under `jobs/`, so they go with the results.
- Retention periods decided 2026-11-07 and set in one place,
  `server/services/results/retention.ts`. `scripts/r2-lifecycle.ts` writes the
  rule files in `infra/r2/` from it, and a unit test fails while they
  differ. After changing a period, rerun the script and apply the files
  (`infra/r2/README.md`). Retention also becomes a product
  feature later (longer for paid plans).

Settings and conventions [STACK]

- Secrets in `env.ts` plus `void secret put` (R2 S3 access keys only if
  option A in 5.4 is used).
- Job and upload IDs UUID v7 from the `uuid` package (approved
  2026-11-06, exact pin). Timestamps from SQLite.
- Work-deciding reads use `withSession("first-primary")`.
- `void project logs` is a live tail only. [VOID]
- `worker.limits.cpu_ms`: default 30 s, up to 300000 on Workers Paid. [CF]

## 7. Interfaces

HTTP API (built in M1a; every route but health and formats goes through the gate in
`server/edge/auth.ts` — Bouncer mode or the built-in token mode, section 9)

- `POST /api/uploads` `{ fileName, size }`, `GET /api/uploads/:id`,
  `PUT /api/uploads/:id/parts/:n`, `POST /api/uploads/:id/complete`,
  `DELETE /api/uploads/:id` (abort, open uploads only)
- `POST /api/jobs` `{ inputs: [uploadId], outputs: [spec] }` (202),
  `GET /api/jobs/:id`, `GET /api/jobs/:id/results/:n` (output `n`, from 0;
  attachment, `nosniff`, single byte ranges, 416 past the end),
  `GET /api/jobs/:id/result` (the same for output 0)
- `GET /api/uploads/:id/info` and `GET /api/jobs/:id/preview` (7.3)
- `GET /api/formats`, `GET /api/presets` (public)
- `GET /.well-known/oauth-protected-resource` (public): the RFC 9728 metadata
  document naming the authorization server and the two scopes — MCP OAuth's
  discovery point (stage P2). 404 in token mode, 503 while the Bouncer env is
  half-set.
- Upload size cap: 1 GiB, provisional (DECISIONS 2026-11-06).

MCP tools

- create_upload, complete_upload, submit_job, get_job_status, get_result,
  list_formats, list_presets (read-only), inspect_upload and get_preview (7.3), and
  refresh_upload_links when signed links are on (7.2). `submit_job` takes `preset` and `compression` on each output
- Several outputs (M5 slice 2): one input, 1 to 4 outputs (`MAX_OUTPUTS`,
  counting a preset's phone file). Each output gives one file, in request
  order. A succeeded job lists `results` (`index`, `format`, `fileName`,
  `bytes`, `resultUrl`); `resultUrl` and `outputBytes` stay the first file's.
  File names are `<job>.<ext>`, then `<job>-<n>.<ext>`. `get_result` answers
  with `results`, one link and command for each file, and repeats the first
  at the top level
- Parts are sent over HTTP even when the agent uses MCP; `create_upload`
  returns the part URLs and part size.
- Validation errors must be readable by an agent so it can self-correct.
- Endpoint (built in M1b): `POST /api/mcp`, Streamable HTTP, stateless,
  `@modelcontextprotocol/server` 2.3.1 (`createMcpHandler`, web-standard
  `fetch`). Same gate as the HTTP API (`server/edge/auth.ts`), plus the MCP OAuth face
  since stage P2: 401s carry `WWW-Authenticate` pointing at the metadata route
  above, and a caller holding neither scope gets 403 `error="insufficient_scope"`.
  `create_upload` and `get_result` return absolute URLs.
- Errors: our own errors come back as tool errors (`isError`) carrying the
  same JSON as the HTTP API. A request that does not match a tool's zod
  schema is refused by the SDK before our code runs, as a tool error whose
  text is zod's list of issues (for example `Unrecognized key: "colour"`).

[STACK] How

- MCP tools and HTTP routes wrap the same service functions and share one
  zod schema per operation.
- zod checks each request's shape (unknown fields rejected). Impossible
  combinations are checked in one function, `resolveOutput` in
  `server/services/plan/resolve.ts`, because most need the source's kind and
  dynamic range: KTX2-only formats into explicit DDS, HDR outputs from SDR
  sources, SDR compression of HDR images, basisu formats from non-EXR/HDR
  sources, alpha or colorSpace on basisu formats, supercompression outside
  KTX2, flipY on unflippable sources, animated cubemaps. HEIC, TGA and
  compressed textures are rejected at upload completion; too many frames
  fails the job at its probe step. Volumes and array inputs are not offered
  yet.
- `list_formats` returns every output format, its containers, accepted
  inputs and the `usage` presets.
- Error shape (decided 2026-11-06): `{ error: { code, message, issues:
  [{ path, message, allowed? }] } }` for HTTP and MCP alike
  (`server/services/data/errors.ts`). Codes and statuses: `invalid_request` 400,
  `unauthorized` 401, `forbidden` 403, `not_found` 404, `conflict` 409,
  `unsupported_input` 422, `not_configured` 503, `auth_unavailable` 503.

### 7.1 Multipart uploads through the Worker

Every upload uses R2 multipart through the Workers binding, so each request
stays under the Worker body limit (100 MB on Free and Pro zones) while
files can be up to about 5 TiB. [CF] One code path for small and large
files: a small file is a one-part upload. No R2 presigned URLs, so no
`aws4fetch`, no CORS setup and no account ID in URLs.

1. `POST /api/uploads` with file name, size and type. The service calls
   `UPLOADS.createMultipartUpload(key)`, stores `{ uploadId, key, size,
   partSize, status: "open" }` in D1, and returns the upload ID, the part
   size and the number of parts.
2. `PUT /api/uploads/:id/parts/:n` with the raw bytes and a
   `Content-Length`. The service calls `resumeMultipartUpload(key,
   uploadId).uploadPart(n, body)` and stores the returned `etag` in D1.
   Parts can be sent in parallel and retried.
3. `POST /api/uploads/:id/complete`: the service reads the part list from
   D1, calls `complete(parts)`, checks the final size, marks the upload
   `complete`. Only complete uploads can be used in a job.
4. `DELETE /api/uploads/:id` aborts.

R2 rules that shape this [CF]

- All parts must be the same size except the last, which can be smaller.
  The server picks the part size: 64 MiB (under the 100 MB body limit).
  Minimum part size is 5 MB except the last (from the docs' sample code).
- At most 10,000 parts; 4.995 TiB per multipart object, 5 GiB per part.
- The app must track `uploadId` and part etags itself (D1 here).
  `resumeMultipartUpload` does not check that the upload exists, so
  handle a missing upload as an error.
- A `ReadableStream` part needs a known length, so require
  `Content-Length`.
- Incomplete uploads are aborted by R2 after 7 days by default; our
  lifecycle rule makes it 1 day, and the sweeper marks the D1 row expired.
- Part uploads pass through the Worker, so they count as Worker requests
  and bandwidth. That is the price of avoiding presigned URLs; revisit with
  presigned part URLs if it matters (pricing milestone).

Downloads [VOID]

- A route streams the output from `OUTPUTS.get()` with `nosniff` and
  `Content-Disposition: attachment`, so auth and quotas apply. Range
  requests let clients resume big downloads.

### 7.2 Signed links for MCP clients

An MCP client signed in with OAuth keeps its token to itself, so its shell
cannot send the `Authorization` header the part and result routes need. With
`LINK_SIGNING_SECRET` set (at least 32 characters, used for nothing else),
the MCP tools return signed URLs instead (`server/services/results/links.ts`):

- `?expires=<unix seconds>&signature=<hex>`, an HMAC-SHA256 (WebCrypto) over
  the operation, the upload or job ID, its owner and the expiry. Compared
  with `crypto.subtle.verify`, which takes constant time.
- Two operations only: send the parts of one upload (`PUT
  /api/uploads/:id/parts/:n`) and download one job's result (`GET
  /api/jobs/:id/result` or `/results/:n`). No other route reads the signature.
  A download signature also covers the output number, so one link opens one
  file.
- Links expire after 15 minutes, or earlier when the file behind them goes: a link
  never outlives its result or upload (6.1). `refresh_upload_links` (open uploads, only
  the missing parts) and `get_result` give new ones.
- Permission, ownership and organization membership are checked when a link is
  issued, not when it is used: a link carries no credential to ask Bouncer about.
  Revoking a key or token, or removing a member from an organization, leaves
  issued links working until they expire; no new ones are issued.
  The upload's status and the result's expiry are still checked on use.
  Changing the secret ends every link at once.
- A request with an `Authorization` header is judged by the header alone.
- The tool answers carry a ready-to-run curl `command`, `linksExpireAt` and
  `nextStep`, and the server sends the whole flow as MCP `instructions`. A
  client without a shell cannot upload; it can give the user the command, or
  a download link to open in a browser.
- Signatures are never logged by the app. Workers Logs are off unless someone
  opts in, and opting in must set `observability` to
  `{ enabled: true, redact_query_string: true }` together, in the config or
  the dashboard. A live tail may show full URLs.
- Commands are for a POSIX shell. A user's file name appears in one only when
  it is plain ASCII letters, digits, `.`, `_`, `-` and spaces; otherwise the
  command reads a stand-in name the client copies the file to. URLs are single
  quoted.
- Downloads are sent with `Cache-Control: private, no-store`.
- Without the secret nothing changes: plain URLs that need the header.

### 7.3 Instant tools: inspect and preview

**Inspect** (`inspect_upload { uploadId }`, `GET /api/uploads/:id/info`) answers for a
complete upload without a sandbox (`server/services/uploads/inspect.ts`, `textures:read`):
file name, kind, dynamic range, size in bytes, `mayBeAnimated`, and `notes` naming
whatever is missing.

- `width` and `height` come from the Cloudflare Images binding's `.info()` (not billed),
  for PNG, JPEG, GIF, WebP and AVIF files up to 20 MB. Cloudflare lists AVIF input for
  Enterprise plans only [CF], so it may be missing. Other kinds have no dimensions.
- `.info()` reads the whole file, so its answer is stored as `uploads/<id>/info.json` and
  the file is read once per upload. A failed read is tried again after an hour.
- `.info()` reports neither alpha nor frames. `alpha` and `frames` are filled in only
  where the first bytes settle them. For a PNG the first 64 KiB are read: an APNG's `acTL`
  chunk gives its frame count, and `frames` is left out when neither it nor the image data
  is reached. A job treats every PNG as a still image, so an APNG has `mayBeAnimated`
  false and a note that only its default image is converted.
- Any error from the binding, error 9422 (free limit reached) included, gives the same
  answer without dimensions.

**Preview** (`get_preview { jobId }`, `GET /api/jobs/:id/preview`): a WebP of the job's
first output, at most 256 pixels on its longest side, made by every job in its own
sandbox and stored as `jobs/<jobId>/preview.webp`. What it shows depends on whether a
tool in the image can decode the output (tested 2026-12-13: ctt decodes no compressed
texture, basisu only some):

| First output                                                       | Preview shows       |
| ------------------------------------------------------------------ | ------------------- |
| BC1, BC2, BC3, BC4, BC5, BC7 or `rgba8unorm` in DDS (also `.lzma`) | the encoded texture |
| the same without mipmaps and over 2048 pixels                      | the source          |
| ASTC LDR in KTX2, up to 2048 pixels, not zlib                      | the encoded texture |
| any BC or uncompressed format in KTX2 (`web-ktx2`'s first file)    | the source          |
| BC4 signed, BC5 signed, BC6H, ETC, EAC, ASTC HDR, UASTC HDR        | the source          |
| any other uncompressed format                                      | the source          |

"The source" is the image the encoder was given: after decoding, resizing and flipping,
before the channel swizzle and the cubemap projection. It has no compression artifacts.
`get_preview` says which in `of` (`texture` or `source`), the HTTP route in the
`Paparazzi-Preview-Of` header.

```mermaid
flowchart LR
  A[first output written] --> B{basisu can decode it?}
  B -- yes --> C[one mip level or the KTX2, basisu -unpack]
  B -- no --> E
  C -- fails --> E[source image, through ctt if libvips cannot read it]
  C --> D[libvips: WebP]
  E --> D
```

A preview never fails its job: after 60 s or any error the job has none, `get_preview`
answers 404, the job carries a warning and the error is logged. It is the last work of a
job: output 0, which it shows, is encoded after the others. It is skipped, with a warning,
when the time the job has already run plus the preview's estimate (10 s plus 800 ms per
megapixel of the image given to the encoder, at most 60 s) passes the 10 minutes of the
cost check (section 8). Previews are read under the result's rules (owner, expiry,
attachment, `nosniff`) and have no signed link; the MCP tool returns the picture itself.

## 8. Job lifecycle

Queue plus consumer, with the consumer driving the sandbox.

1. Submit: validate (including that the upload is `complete`), write job
   row `queued`, send `queues.jobs.send({ jobId })`.
2. Consumer (`queues/jobs.ts`, `maxBatchSize = 1`): claim with a
   conditional `UPDATE ... WHERE id = ? AND status = 'queued'`. No row
   changed means a duplicate delivery: ack and stop.
3. Move inputs in, run the steps, move outputs out (section 5.4).
4. Record `succeeded` or `failed` with step results and warnings.
5. `sandbox.destroy()` in `finally`.

Job time limit

- A queue consumer may run for 15 minutes of wall-clock time. [CF] Each job
  gets a 13-minute `AbortSignal` budget, leaving time to record the result.
- The `quality` mapping keeps `high` below basisu's very slow levels.
- Jobs that clearly cannot fit fail at the start of the job, within seconds
  (decided 2026-11-07): a measuring step reads the input's width, height and
  layers inside the sandbox (`vipsheader` for PNG, JPEG, TIFF, GIF, WebP and
  AVIF; `jxlinfo` for JPEG XL; our `image-size.ts` header reader for BMP,
  EXR, Radiance, DDS and KTX2), and `server/services/plan/cost.ts` multiplies the
  pixel count by the measured cost of the format and quality (3.4). The pixel
  count is that of the prepared image (3.4, prepare options), so a shrunk
  input is cheap and an enlarged one is checked at its new size; a prepared
  size over the dimension or pixel limit fails the same way. Over 10
  minutes of encoding fails the job with a message naming the qualities that
  would fit. The Worker cannot do this at submit: it does not know an image's
  dimensions. Others fail with a clear timeout error that names the stage.
  Workflows stay parked.

Queue facts [CF][VOID]

- Up to 250 concurrent consumer invocations; up to 100 retries; messages up
  to 128 KB (we send only IDs).
- Void sets no dead-letter queue, so D1 is the source of truth. A cron
  (`crons/sweep-stuck-jobs.ts`, every five minutes) marks jobs `running`
  for over 20 minutes since their claim, and jobs `queued` for over an hour
  since creation, as `failed`, and destroys the sandboxes of the running
  ones. The same cron marks succeeded jobs past the result retention period,
  completed uploads past the upload period and open uploads past the
  unfinished-upload period as `expired` (6.1), so D1 matches what R2's
  lifecycle rules delete. It deletes nothing itself. An expired result
  answers 404 saying how long results are kept; an expired upload is
  refused at submit.
- Retries: `maxRetries = 30`, 60 s apart, for "no sandbox free"
  (`SandboxLimitError`, caught as its parent `UsageLimit`, which hands the
  job back to `queued`) and for errors before the claim. A retry that finds
  the job already `running` stops, so a consumer that dies mid-job leaves it
  to the sweeper.
- Job statuses `queued`, `running`, `succeeded`, `failed`, `expired`;
  upload statuses `open`, `complete`, `aborted`, `expired`. All changed by
  conditional `UPDATE`.

A job with several outputs runs them one after another in one sandbox, and
stores each file before the next starts, under `jobs/<jobId>/` (the second
and later ones in a folder named by their number). It succeeds only when
every output does. Files already stored by a job that then fails cannot be
downloaded, and the lifecycle rule deletes them with the rest.

## 9. Product concerns

- Auth (decided 2026-12-10, built 2026-12-11 for the HTTP API and the existing MCP
  route; research and stages in `docs/research/auth-with-bouncer.md`)
  - One gate, `requireCaller` in `server/edge/auth.ts`, in two modes. Bouncer mode
    (`BOUNCER_AUTH_URL` and `BOUNCER_APP_URL` set): the published
    `@kiffcollective/bouncer-kit` turns a session cookie, a `bnc_` API key or an
    OAuth access token into one Principal; the owner of uploads and jobs is
    `principal.id`, and `principal.orgId` is stored on every row and decides access
    when it is set (below).
    Token mode (the M1 gate kept whole, for self-hosting, development and CI; both
    Bouncer URLs unset): HS256 JWT with `JWT_SECRET`, owner = `sub`, all permissions.
    Exactly one Bouncer URL set: 503 `auth_unavailable`, never a fallback to token
    mode. No credential, or neither mode configured: 401 / 503, never access.
  - Every route names its permission from `bouncer.permissions.json`:
    `textures:convert` for uploads and jobs (spends sandbox time), `textures:read`
    for formats, own jobs and results. The MCP route checks per tool instead, so a
    read-only key can still call its read tools; HTTP routes and MCP tools decide
    through the same `callerCan`, which takes the authenticated mode explicitly —
    a null principal in Bouncer mode is refused, never treated as token mode's
    grant-all.
  - Error codes: `unauthorized` 401, `forbidden` 403 (valid caller, missing
    permission), `auth_unavailable` 503 (auth server unreachable, or the Bouncer
    env half-set; fail closed).
  - MCP OAuth (stage P2, built 2026-12-11) on `/api/mcp`: every 401 carries
    `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource",
    scope="textures:read textures:convert"` (`error="invalid_token"` when a credential
    arrived but failed), and the route requires one of the two permissions, so a
    caller holding neither gets 403 with `error="insufficient_scope"` naming both —
    the tools still check their own, so a read-only key keeps its read tools. The
    metadata document (RFC 9728) is public at `/.well-known/oauth-protected-resource`:
    `resource` is the origin (the one audience, plan 10.3 A), `authorization_servers`
    names Bouncer, `scopes_supported` is the two permissions. Token mode has no OAuth:
    the route answers 404 and its 401s carry no challenge; a half-set Bouncer env
    answers 503 on the metadata route too. Dynamic client registration needs Bouncer
    change B2 (stage P3), so unknown MCP clients use a `bnc_` key or an admin-created
    client.
- Ownership (decided 2026-12-11). An upload or job made with an organization
  credential belongs to the organization, not to the key or user that made it.
  Every read and write of it (HTTP, MCP) needs a caller whose principal names that
  organization now, with the route's or tool's permission: any member or key of
  the organization may; a removed member is refused immediately for cookie
  sessions and `bnc_` API keys, but an OAuth access token already issued
  keeps full HTTP and MCP access to that organisation's rows until it expires
  (up to 15 minutes), and an already issued signed link works until it expires
  (up to 15 minutes). A row without an
  organization is personal: only the caller that made it (`principal.id`, or `sub`
  in token mode), whatever organization their credential names today. Anything
  else answers exactly like a missing ID. One rule, one module
  (`server/services/data/ownership.ts`). Signed links are the exception: membership is
  checked when they are issued (7.2).
- Concurrency caps through D1: queued plus running jobs, one conditional INSERT,
  `MAX_CONCURRENT_JOBS_PER_OWNER`, default 3, 409 for both interfaces. An
  organization's jobs count together, whichever key or member submitted them;
  personal jobs count per user. Usage quotas wait for the pricing milestone, but
  we record sandbox seconds per job from
  day one (fractional seconds, first file operation to sandbox destroy,
  `jobs.sandbox_seconds`), and the caller's organization on every row
  (`org_id`, nullable), which Bouncer's billing subject needs (M3).
- Outputs served as attachments with `nosniff`. [VOID]
- Metrics are opt-in and off by default (`@kiffcollective/metrics`, README "Metrics"):
  product and operational events in separate Analytics Engine datasets, with no
  organization, user or key IDs. Sandbox seconds are a billing figure, never a metrics
  event. The committed `void.config.ts` declares no dataset.

## 10. Milestones

- M0 (foundation spike), done 2026-11-06
  1. Void app skeleton, one route, one D1 table, both buckets, deployed on
     Workers Paid.
  2. Image with ctt, basisu and libvips, built locally. From a dev route:
     PNG to BC7 DDS and ASTC KTX2; EXR to BC6H (ctt) and ASTC HDR 6x6
     (basisu); a cross cubemap through ctt into basisu; an animated WebP to
     a texture array. Record timings for each `quality` level.
  3. Deployed, driven from a queue consumer. Test R2 mounting (5.4 option
     A), a file over 100 MiB, `/proc/cpuinfo`, cold start time.
- M1 (it works), split into M1a and M1b (`docs/roadmap/v1.md`), done and
  deployed 2026-11-07
  - M1a: multipart uploads (7.1) and downloads; sniffing, routing function,
    argument builder and validation for every route; HTTP API.
  - M1b: job lifecycle (state machine, time budget, sweeper cron,
    retries, expiry), cost check, streamed outputs; MCP route over the
    same services.
- M2 (it is safe to open)
  - API keys, ownership checks, concurrency caps, sandbox seconds per job.
  - Golden test corpus; the quality questions in section 11.
  - Basis Universal outputs, only if users ask.
- M3 (pricing): see section 12.
- M4 to M6 (asset pipeline, after M2's safety items): prepare step; LZMA,
  Crunch, presets and several outputs per job; instant inspect, previews
  and signed result links. See `docs/roadmap/v2.md`.

## 11. Gaps and open questions

Decided this round: R2 multipart uploads through the Worker, two buckets,
default container DDS, default animated output a texture array, HEIC out
for now (`docs/TODO.md`), HDR outputs from SDR sources rejected, pricing
moved to M3.

Open decisions

- Several outputs per job: decided 2026-11-06, built 2026-12-12 (M5 slice 2,
  section 7). The cap is 4.
- Several inputs per job: decided 2026-11-06. The API and the jobs table
  take `inputs: uploadId[]`, but M1 accepts exactly one. Six separate
  faces and multi-file arrays are enabled later.
- Frame cap for animated inputs: 256 frames (decided 2026-11-06, 3.3).
- Auth (decided 2026-12-10, HTTP API built 2026-12-11, MCP OAuth face 2026-12-11):
  one gate in `server/edge/auth.ts`
  covers two modes. Bouncer mode (KIFF's sign-in service, `BOUNCER_AUTH_URL` +
  `BOUNCER_APP_URL`): API keys, session cookies and OAuth access tokens become one
  Principal; owner = `principal.id`; permissions come from
  `bouncer.permissions.json`, checked per route. Token mode (the M1 HS256 JWT gate,
  kept for self-hosting and development): owner = `sub`, all permissions. The live
  end-to-end checks (P4's smoke scripts, P5's real client) and the first production
  key are still open; see
  `docs/research/auth-with-bouncer.md` sections 6 and 9.
- Retention periods: decided 2026-11-07 (6.1): uploads 2 days, unfinished
  uploads 1 day, results 7 days, configurable in
  `server/services/results/retention.ts`.

To test in M0

- R2 mount in the sandbox through Void (5.4 option A): not possible with
  Void 1.4.0's API. Option B is used (5.4, DECISIONS 2026-11-06).
- SSE 4.1 and AVX2 on Cloudflare container hosts: both present. A
  `standard-4` sandbox reports "AMD EPYC", 8 logical CPUs, `sse4_1` and
  `avx2` in `/proc/cpuinfo` (2026-11-06, one host; not a guarantee for all).
- Cold start on Cloudflare (2026-11-06, three runs, each a new sandbox ID):
  first command 571, 215 and 202 ms, second command about 50 ms. The very
  first request after a deploy took 4.6 s end to end. Cloudflare may keep
  instances warm, so treat sub-second starts as typical, not guaranteed.

Answered with M2's golden corpus (2026-12-10, `docs/research/quality-probes.md`)

- Cubemap face orientation in ctt's cross and strip slicing: faces +X, -X, +Y,
  -Y, +Z, -Z from the usual cross cells, unturned; the vertical cross's -Z is
  turned 180 degrees; strips are horizontal only.
- basisu HDR mipmap filtering: a 2x2 box in linear light. `mipFilter` has no
  effect on the basisu formats (`docs/TODO.md`).
- Edge padding in ctt's encoders: the edge pixel is repeated.

Format and quality

- [?] Which ETC variants and ASTC block sizes the `usage` presets pick.
- [?] BC6H signed vs unsigned: `bc6hsf` uses the AMD encoder only.

Tooling

- [x] Crunch: decided 2026-12-11 to defer. Zlib licence; the Unity fork is unmaintained and
      its build is unproven. Still wanted later as an opt-in for Unity users, described as
      DXT or ETC only, saving disk and download size only, decompressed on the CPU at load,
      slow to compress, lossy and adjustable (Unity 2020.1 manual). Not in the image until
      then. See `docs/research/lzma-crunch-and-images-binding.md` sections 2 and 4.2.
- [x] LZMA: decided 2026-12-11. A plain `.lzma` file from `xz --format=lzma` at preset 6,
      described only as a compressed binary, with no Resonite promise. See
      `docs/research/lzma-crunch-and-images-binding.md` sections 1 and 4.1.
- [x] Void images binding (M6): tested 2026-12-11 in a scratch project. Void 1.14.0 accepts
      `cloudflare: { images: { binding: "IMAGES" } }` (undocumented), types it, runs it under
      `vp dev` and deploys it; `.info()` worked locally and deployed. Billing not tested. See
      `docs/research/lzma-crunch-and-images-binding.md` sections 3.4 and 4.3.
- [?] Maturity: ctt is young (one main author), and Intel's ISPC Texture
  Compressor is archived. Pin versions and keep a golden test corpus.

Licenses (compatible with AGPL-3.0 unless noted)

| Component                                   | License                                    |
| ------------------------------------------- | ------------------------------------------ |
| ctt, ctt-cli                                | MIT or Apache-2.0 or Zlib                  |
| image crate                                 | MIT or Apache-2.0                          |
| bc7enc_rdo                                  | MIT or Unlicense (bc7e.ispc Apache-2.0)    |
| Intel ISPC Texture Compressor               | MIT (archived)                             |
| etcpak                                      | BSD-3-Clause                               |
| AMD Compressonator                          | MIT                                        |
| ARM astcenc                                 | Apache-2.0                                 |
| basisu, Wuffs                               | Apache-2.0                                 |
| TinyEXR                                     | BSD-3-Clause                               |
| libvips                                     | LGPL-2.1-or-later                          |
| libheif                                     | LGPL (version not checked)                 |
| dav1d                                       | BSD-2-Clause                               |
| libjxl, libwebp                             | BSD-3-Clause plus patent grant             |
| cgif                                        | MIT                                        |
| liblzma / xz                                | 0BSD (helper scripts GPL-2.0+, unused)     |
| Cloudflare sandbox SDK                      | Apache-2.0                                 |
| x265 (libheif plugin)                       | GPL; excluded by `--no-install-recommends` |
| poppler, ImageMagick and other libvips deps | not checked                                |
| crunch, s3fs, fuse3                         | not checked                                |
| @kiffcollective/bouncer-core, -kit          | MIT (published npm 0.1.0, read 2026-12-11) |

Quality and operations

- Output verification: unit tests for validation, state transitions and
  routing; smoke scripts for real conversions; a golden corpus
  (`node scripts/golden.ts`, 2026-12-10) that fails on any change to texture
  data or loader-visible headers. Outputs that differ by CPU (ctt's run-time SIMD
  choice) are recorded per CPU and still compared exactly (DECISIONS 2026-12-11).
- [?] Logging: each step's exit code, warnings and trimmed stderr in D1,
  the full log in the outputs bucket under `jobs/<jobId>/log.txt`.

## 12. Pricing (milestone M3, after it works)

TODO. Not designed yet; tracked in `docs/TODO.md`. Facts gathered so far:

Cloudflare Images binding (M6, read 2026-12-13) [CF]

- `.info()`, used by `inspect_upload`, is not billed.
- A transformation is billed once per unique source and parameters a month: 5,000 free,
  then error 9422 on Images Free, or $0.50 per 1,000 on Paid. Paparazzi makes none:
  previews are resized by libvips in the job's sandbox, so their cost is sandbox time
  (not yet measured on production).

Cloudflare cost inputs [CF]

- Workers Paid: $5/month base.
- Containers, billed per 10 ms while running: memory $0.0000025 per
  GiB-second, CPU $0.000020 per active vCPU-second, disk $0.00000007 per
  GB-second. Included each month: 25 GiB-hours memory, 375 vCPU-minutes,
  200 GB-hours disk.
- Egress from containers: $0.025/GB in North America and Europe after 1 TB.
- Worked example: `standard-4` with all 4 vCPUs busy costs about $0.0067 per
  minute ($0.40 per hour). The included amounts cover roughly 90 minutes of
  busy `standard-4` time a month.
- Not yet costed: R2 storage and operations, Worker requests for upload
  parts and downloads, D1, Queues.

Questions for M3

- [?] Pricing model (per job, per sandbox second, per output megapixel,
  monthly plans).
- [?] Quotas per plan, built on the sandbox seconds we already record.
- [?] Retention per plan.
- [?] Presigned part URLs to cut Worker traffic, if upload volume makes it
  worth the extra dependency.
- [?] Splitting SDR and HDR images onto smaller instance types (section 4).
