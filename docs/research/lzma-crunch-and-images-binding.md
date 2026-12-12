# LZMA, Crunch and the Void images binding (2026-12-11)

Research for roadmap M5 (LZMA, Crunch) and M6 (previews, `inspect_upload`). It answers the
three open items in SPEC 11 and `docs/TODO.md`. Docs only: nothing was built, no code
changed, nothing was posted upstream. The Operator has since decided all three (section 4),
and a scratch test of the images binding was run and deleted (section 3.4).

How to read the claims: each one has a link and the date it was read (all 2026-12-11
unless stated). "Not confirmed" means I could not check it from a primary source or a test.
"Tested" means I ran it on this desktop (Windows, Git Bash, xz 5.8.2), not on the
container (Debian trixie ships xz-utils 5.8.1, [Debian source index](https://sources.debian.org/api/src/xz-utils/), read 2026-12-11).

## Summary

| Question | Short answer                                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LZMA     | Decided: a plain `.lzma` from `xz` at preset 6, described only as a compressed binary. No Resonite promise.                                                                                                  |
| Crunch   | Decided: deferred, but still wanted later as an opt-in for Unity users. Code is Zlib-licensed and unmaintained; build unproven.                                                                              |
| Images   | Decided: use the binding. A scratch test showed Void 1.14.0 accepts `cloudflare: { images: { binding: "IMAGES" } }`, types it, runs it under `vp dev` and deploys it. `.info()` worked locally and deployed. |

## 1. LZMA

### 1.1 What the formats are

LZMA has three common wrappers. They are not interchangeable.

| Name                   | Header                                                                          | Notes                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.lzma` ("LZMA alone") | 13 bytes: 1 properties byte, 4 bytes dictionary size, 8 bytes uncompressed size | The legacy format. [lzma-file-format.txt](https://raw.githubusercontent.com/tukaani-project/xz/master/doc/lzma-file-format.txt), read 2026-12-11 |
| `.xz`                  | Container with magic bytes, block and index structures, a check, LZMA2 inside   | The default of `xz`. [xz.1](https://raw.githubusercontent.com/tukaani-project/xz/master/src/xz/xz.1), read 2026-12-11                            |
| Raw LZMA1 / custom     | Whatever the writer chose                                                       | Needs the writer's framing to be known                                                                                                           |

What `xz` writes when asked for `.lzma`: xz.1, section "Streamed vs. non-streamed .lzma
files", says all `.lzma` files made by `xz` mark the uncompressed size as unknown and end
with an end-of-payload marker. Tested: `xz --format=lzma -6` on a 10 MiB file began with
`5d 00 00 80 00 ff ff ff ff ff ff ff ff`, which is lc/lp/pb properties 3/0/2, an 8 MiB
dictionary and an unknown size. So `xz` cannot write a `.lzma` file with a known size and
no end marker. The xz.1 page says to use LZMA Utils or the LZMA SDK for that.

### 1.2 What loaders expect

| Consumer             | What I found                                                                                                                                                                                                                                                                                                                             | Source (read 2026-12-11)                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resonite textures    | The variant table lists `BC7_LZMA`, `ETC2_RGB_LZMA`, `ASTC_6x6_LZMA` and others, and says variants are made by the cloud and "should not be relied on". **No framing is documented for textures. Not confirmed.** Variants are generated server side from an uploaded original, so a user does not upload an LZMA texture.               | [Asset variant](https://wiki.resonite.com/index.php?title=Asset_variant&action=raw), [Texture compression formats](https://wiki.resonite.com/index.php?title=Texture_compression_formats&action=raw) |
| Resonite other files | The Data Tree page says Resonite uses the 7-Zip LZMA SDK and writes "raw" or "alone" data that other tools may not read. It is a 5-byte properties blob (always `5D 00 00 20 00`, 2 MiB dictionary, lc 3, lp 0, pb 2, no end marker), then two 64-bit sizes, 21 bytes in all. AnimX says the same stream "must not write an EOF marker". | [DataTree](https://wiki.resonite.com/index.php?title=DataTree&action=raw), [AnimX](https://wiki.resonite.com/index.php?title=AnimX&action=raw)                                                       |
| Unity                | LZMA is an AssetBundle option: it compresses the whole content section as one stream and must be fully unpacked into RAM to read an asset. Unity recompresses to LZ4 when it caches. LZMA is not supported on the Web platform. Texture import takes source images, not LZMA-wrapped texture files.                                      | [AssetBundle compression](https://docs.unity3d.com/6000.0/Documentation/Manual/AssetBundles-Cache.html)                                                                                              |
| Godot                | Its `Compression` modes are FastLZ, Deflate, Zstd, Gzip and Brotli. LZMA is not among them. I found no LZMA texture path.                                                                                                                                                                                                                | [compression.h](https://raw.githubusercontent.com/godotengine/godot/master/core/io/compression.h) (master)                                                                                           |
| Babylon.js           | Operator-supplied page (a v3.0-era page): it picks a compressed format per device from an ordered suffix list (ASTC, DXT, PVRTC, ETC2, ATC, ETC1), using `.ktx` container files or runtime-transcoded `.basis`. It mentions no `.dds`, `.ktx2`, LZMA or Crunch.                                                                          | [Multi-platform textures](https://doc.babylonjs.com/features/featuresDeepDive/materials/advanced/mutliPlatTextures), read 2026-12-11 (by the Operator)                                               |
| Anything else        | I did not find another engine that documents LZMA-wrapped textures as an input. Not confirmed for engines I did not check (Unreal, Bevy, three.js).                                                                                                                                                                                      | n/a                                                                                                                                                                                                  |

What this means: the only named consumer, Resonite, uses LZMA on its own server-made
variants and on its own data files. The texture framing is not public in the places I
looked. The Resonite source is not public, so I could not read the loader. If the framing
for textures matches the Data Tree framing (21-byte header, no end marker), `xz` cannot
produce it. That is a guess, not a finding.

SPEC 3.2 already says LZMA is a separate last step on the finished file. That stays true,
but "which framing" has no answer yet.

### 1.3 Level, dictionary size and cost

From the xz.1 preset table (read 2026-12-11; these are LZMA2 figures, LZMA1 is close but
not identical):

| Preset | Dictionary | Compress memory (1 thread) | Decompress memory |
| ------ | ---------- | -------------------------- | ----------------- |
| `-3`   | 4 MiB      | 32 MiB                     | 5 MiB             |
| `-6`   | 8 MiB      | 94 MiB                     | 9 MiB             |
| `-7`   | 16 MiB     | 186 MiB                    | 17 MiB            |
| `-9`   | 64 MiB     | 674 MiB                    | 65 MiB            |

xz.1 also says a dictionary larger than the input is wasted memory, and that threaded mode
needs about 3 x 3 x dictionary per thread on top of that. `.lzma` output is single
threaded in practice, so use the single thread figures.

Sizing for our files: a 4096 x 4096 BC7 texture with mipmaps is about 21 MiB (16 MiB plus
about a third, from the byte counts in the Resonite size table above). A dictionary of
8 MiB (`-6`) covers the repeats that matter in block data and costs about 94 MiB to
compress, small next to the 12 GiB on `standard-4` (SPEC 5.3). The Resonite Data Tree
uses 2 MiB, which is a fact about that file type, not a rule for textures.

Time: **not measured on the container.** I made no timing claims because the desktop
numbers would not carry over. A smoke case with a 16 MiB BC7 file at `-6` and `-9e` on a
`standard-4` sandbox would settle it, and fits the M5 checklist.

Tuning: xz.1 says `lp` and `pb` can help for data with a fixed alignment, and BCn blocks
are 8 or 16 bytes. Whether `pb=4,lp=4` beats the default 3/0/2 on block data is **not
tested**.

### 1.4 Is `xz` in the image enough?

| Need                                                        | Enough?                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A standard `.lzma` file (unknown size, end marker)          | Yes. `xz --format=lzma --lzma1=preset=6 -c in > out`, as an argument array per the project rules.                                                                                                                                                                                                                                                |
| A standard `.xz` file                                       | Yes.                                                                                                                                                                                                                                                                                                                                             |
| Known size in the header, or no end marker (Resonite style) | No. `xz` always writes an end marker with an unknown size (xz.1). Needs the LZMA SDK (7-Zip's public domain C code, [lzma-file-format.txt](https://raw.githubusercontent.com/tukaani-project/xz/master/doc/lzma-file-format.txt) credits it) or our own small writer around it. That is a new dependency, so it needs your approval (AGENTS.md). |
| A custom frame (9-byte header and so on)                    | Not by `xz` alone. A header written by our own code plus an `xz --format=raw` body could work, but a raw LZMA1 body still ends with an end marker. Not confirmed against any loader.                                                                                                                                                             |

Licence: liblzma is 0BSD (SPEC 11 already records this).

### 1.5 Recommendation (LZMA, accepted)

Build LZMA in M5 only as the plain `.lzma` file from `xz --format=lzma`, at preset 6, and
call the option by that name: `compression: "lzma"` writes a standard `.lzma` file, and
the API response says so. Do not describe it as "Resonite LZMA". Do not promise that
Resonite or any engine loads it. Record the file extension `.lzma` in SPEC. If the
Operator later learns Resonite's texture framing, add a second value for it then.

## 2. Crunch

### 2.1 Which fork

| Item  | Original (BinomialLLC/crunch)                                                                                          | Unity fork (Unity-Technologies/crunch, branch `unity`)                                                                                                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| State | Archived. Last push 2025-05-25 (an MSVC 2022 fix). 32 open issues.                                                     | Not archived. Last push 2021-10-25. Last commit on `unity` 2018-10-23. 15 open issues.                                                                                                                                        |
| ETC   | `crn_etc.cpp`, `crn_rg_etc1.cpp` exist. README: only plain block compression to ETC1 and ".CRN does not support ETC1". | `inc/crnlib.h` lists `cCRNFmtETC1`, `ETC2`, `ETC2A`, `ETC1S`, `ETC2AS`. Commit messages from 2018 say "Implement ETC1S/ETC2AS image compression". I did not run it. The older README text about ETC1 is still in that branch. |
| Build | `crnlib/Makefile` only, flags include `-march=core2`.                                                                  | Same.                                                                                                                                                                                                                         |

Sources, all read 2026-12-11: [Unity fork README](https://raw.githubusercontent.com/Unity-Technologies/crunch/unity/README.md), [crnlib.h on the `unity` branch](https://raw.githubusercontent.com/Unity-Technologies/crunch/unity/inc/crnlib.h), GitHub repository metadata and commit lists for [Unity-Technologies/crunch](https://github.com/Unity-Technologies/crunch) and [BinomialLLC/crunch](https://github.com/BinomialLLC/crunch).

### 2.2 Licence

Zlib. The [license.txt](https://raw.githubusercontent.com/Unity-Technologies/crunch/unity/license.txt) of the Unity fork says "crunch/crnlib uses the ZLIB license". The README adds that some parts are public domain (Igor Pavlov's LZMA, RYG's `crn_ryg_dxt*`, Sean Barrett's `stb_image.c`). GitHub shows the licence as "NOASSERTION" only because it does not recognise the file. Zlib is compatible with AGPL-3.0. This closes the "crunch: not checked" line in SPEC 11's table for the code in these two repositories. I did not audit every source file's header.

### 2.3 Build difficulty on our image

**Not tested.** This desktop has no C++ toolchain and Docker is off, so I did not try a build. From the files:

- There is no CMake file. There is a hand written Makefile with `-march=core2` and `-fomit-frame-pointer -ffast-math`, written for gcc 4.5 era compilers (README, "Building the Examples").
- Open upstream issues about Linux builds: #6 "Building crunch on linux", #17 "Ubuntu build: wrong compiler settings", #27 "autotools" ([issue list](https://github.com/BinomialLLC/crunch/issues), read 2026-12-11). Closed ones (#11, #25) mention gcc "ambiguity" errors, which are the kind that appear with newer compilers.
- It would need a fourth Dockerfile stage and a patched or wrapped Makefile. That is more work than the basisu stage.
- Crunch is also single-purpose: it reads and writes its own `.crn` and clustered DDS. Our chain starts from ctt output. We would feed it the source image again, not the BCn file.

### 2.4 Size and speed benefit

- Size: the README says about 1 to 1.25 bits per texel for 2D textures, against 4 bits for DXT1 and 8 for DXT5 ([README](https://raw.githubusercontent.com/Unity-Technologies/crunch/unity/README.md)). That is the author's claim, lossy, and I did not reproduce it.
- It also has a clustered DDS mode, which keeps the DDS container and is "intended to be the simplest/fastest way" (README), meant to be compressed further by LZMA or similar.
- Speed: the README says "the majority of compression steps are multithreaded" and gives no encode times. **Not measured.** `docs/TODO.md` already holds the task to measure it on `standard-4`.
- Resonite lists `_Crunched` variants (Asset variant page) but says they are server made. Whether any consumer reads a `.crn` file that we would write is **not confirmed**. Resonite's wiki does not say which Crunch fork or file layout it reads.

### 2.5 Recommendation (Crunch, accepted)

**Defer, and drop the ETC2 part.**

- Do not add Crunch to the Dockerfile in M5. No named consumer is known to read our output, the build is unproven, and the source is unmaintained.
- Drop "Crunch for ETC2" for now. It exists only in the abandoned Unity fork, and I did not confirm it works.
- Keep "Crunch, DXT family" as a candidate. Revisit as an opt-in for Unity users (section 4.2), or if the hand test in Resonite (TODO) shows a Crunch file is useful there.
- If revisited: the first step is a throwaway build of the Unity fork in a scratch container with Docker started by the Operator, then a bench on `standard-4`.

## 3. The Void images binding

### 3.1 What was found

Atlas checked on 2026-12-11 and found that the installed Void 1.14.0 docs
(`node_modules/void/docs`, `integrations/cloudflare.md` lines 50 to 60) list only D1, KV,
R2, Workers AI, static assets, Queues and Durable Objects, and no Cloudflare Images or
Media Transformations binding.

I confirmed that table myself from the published package: I downloaded `void@1.14.0` with
`npm pack` into a scratch folder and read the same lines. They match. (This worktree has
no `node_modules`, so I read the tarball, not the project copy. Same version.)

I also found something the docs do not say. The package's compiled code knows about an
`images` binding:

- `dist/wrangler-CrbVr71-.mjs` names `images` as a binding kind (label "Images") and as a
  "singleton" that needs a `binding` name. It does the same for `stream` and `media`.
- `dist/route-types-DlzMqWRS.mjs` maps `images` with field `binding` to the type
  `ImagesBinding`, next to the same entries for `ai`, `browser` and `media`.
- `docs/guide/type-safety.md` ("Custom Binding Types") and `docs/reference/config.md` say
  that anything placed in the `cloudflare` block of `void.config.ts` is written into the
  generated Cloudflare config and typed on `c.env`. The example given is a rate limiter,
  which is also not in the table of built in bindings.

So an `images: { binding: 'IMAGES' }` entry in `cloudflare` probably works. That was an
inference from compiled code when this was first written; section 3.4 records the test that
confirmed it. The docs still do not list it, which is a docs and behaviour difference to
report under AGENTS.md.

### 3.2 What it means for M6

- The first M6 checklist item says: "Check that the installed Void version can declare the
  Cloudflare `images` binding. If it cannot, stop and report." Read strictly, the docs say
  it cannot, so M6 stops at item one until the Operator decides. This is that report.
- `inspect_upload`: the plan uses the binding's free `.info()` for web formats under 20 MB
  ([Images pricing](https://developers.cloudflare.com/images/pricing/index.md): "Calls to the Images binding's `.info()` method are not billed", read 2026-12-11) and stored sniff data for the rest. Without the binding, the stored sniff data
  (SPEC 5.1) is all there is. It gives the type but not dimensions, alpha or frame counts.
- Previews: the roadmap already makes the preview an extra output of the same job, decoded
  in the sandbox. The binding only does the last resize to WebP. libvips is in the image
  and can do that resize, so previews do not strictly need the binding. They would cost
  sandbox time instead of transformations.
- Cost if the binding is used: transformations are free to 5,000 unique a month on Images
  Free (then error 9422), and $0.50 per 1,000 on Paid ([Images pricing](https://developers.cloudflare.com/images/pricing/index.md), read 2026-12-11). The Images binding page says every uncached call decodes and
  re-encodes the image, and advises enabling Workers Cache ([binding docs](https://developers.cloudflare.com/images/optimization/binding/index.md), read 2026-12-11).
- Media Transformations (`media`) is the same situation, and flipbooks already wait for it
  to leave beta (DECISIONS 2026-12-09).

### 3.3 Options (as considered before the test)

```mermaid
flowchart TD
  A[M6 needs image info and previews] --> B{Binding available?}
  B -->|declare it in void.config.ts cloudflare block| C[Option 1: test the undocumented key]
  B -->|separate Worker with its own wrangler config| D[Option 2: raw wrangler outside Void]
  B -->|no binding| E[Option 3: sandbox only]
  B -->|ask or wait for Void| F[Option 4: wait]
```

| Option                               | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                           | Good                                                                                                               | Bad                                                                                                       | Unknown                                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1. Declare it in `void.config.ts`    | Put `images: { binding: 'IMAGES' }` in the `cloudflare` block and run `void prepare`.                                                                                                                                                                                                                                                                                                                                                                | Smallest change. Typed on `c.env`. Void provisions and deploys it.                                                 | Not in the docs; may change or break at a Void upgrade.                                                   | Whether `void dev` runs it locally, and whether deploy accepts it. A half day test would answer both. |
| 2. Raw wrangler binding outside Void | Void owns the generated Cloudflare config and rewrites it (config.md: remove generated values from `void.lock.json`; "put ongoing custom settings in `cloudflare` in `void.config.ts`"). A hand edited wrangler file in this app is not the supported route. The workable form is a second, tiny Worker with its own `wrangler.jsonc` and an `images` binding, called from the app through a service binding (a documented binding type: `Fetcher`). | Void's docs cover service bindings. Keeps Images out of the main Worker.                                           | A second deploy target, a second place for CI, auth between the two, and a new thing to keep in step.     | How it deploys beside a Void app in our CI.                                                           |
| 3. A different preview route         | No binding. Previews and image info come from the sandbox (libvips and ctt, already in the image). `inspect_upload` returns stored sniff data, plus a header parse in the Worker for common types if the Operator wants it.                                                                                                                                                                                                                          | No new product on the bill. Uses tools already tested. Works for formats the binding cannot read (DDS, KTX2, EXR). | Slower than a free `.info()` call, and a preview costs sandbox seconds. `inspect_upload` is less instant. | Cold start cost per preview (SPEC 11 recorded 200 to 570 ms for a first command, three runs).         |
| 4. Wait                              | Park M6's binding items. Ask Void whether `images` is supported (the Operator would have to do this; I filed nothing).                                                                                                                                                                                                                                                                                                                               | Avoids building on an unsupported key.                                                                             | M6 is blocked.                                                                                            | When, or whether, Void will document it.                                                              |

Options 1 and 3 are not exclusive: option 3 is the fallback if option 1 fails its test.

### 3.4 Scratch test result (Operator, 2026-12-11)

Option 1 was tested in a scratch project, which was deleted afterwards:

- Void 1.14.0 accepts `cloudflare: { images: { binding: "IMAGES" } }` in `void.config.ts`
  and types it as `ImagesBinding`.
- It runs locally under `vp dev`, and deploys with `void deploy --platform cloudflare`.
- `IMAGES.info()` on a 1x1 PNG returned 200 with `fileSize`, `width`, `height` and `format`,
  both locally and deployed.
- Billing was not tested. The Images pricing page says `.info()` is not billed (read
  2026-12-11), so that is the documentation's claim, not a measurement.
- Not tested: other formats, files near 20 MB, `.transform()` and `.output()` for previews.
- The key is still undocumented by Void, so a Void upgrade could change it. Re-run the
  `.info()` check when Void is upgraded.

Option 3 (sandbox only) stays as the fallback if a later Void version drops the key.

## 4. Decisions taken and what is left

### 4.1 LZMA (decided)

- The output is a plain `.lzma` file written by `xz --format=lzma` at preset 6 (8 MiB
  dictionary). There is no user-facing level.
- It is described only as a compressed binary. Paparazzi makes no Resonite promise, now or
  later, and never calls it "Resonite LZMA". The API response says it is a standard `.lzma`.
- The file extension `.lzma` is recorded in SPEC. No new dependency, so no LZMA SDK.
- Still to do in M5: measure time on `standard-4` with a 16 MiB BC7 smoke case (section 1.3).

### 4.2 Crunch (decided)

- Deferred. It is not added to the Dockerfile in M5, and the ETC2 Crunch idea is dropped.
- It is still wanted later as an **opt-in for Unity users**. The Unity 2020.1 manual
  (Texture format by platform, read by the Operator) says Crunch works on DXT or ETC only,
  saves disk and download size only, is decompressed on the CPU at load, is slow to
  compress, and is lossy and adjustable. Any future option must say all of that in its
  description.
- Revisit by first doing the throwaway build trial in section 2.5, with Docker started by
  the Operator. Nothing is built until then.

### 4.3 Images binding (decided)

- Use the binding, declared in `void.config.ts` (section 3.4), with the sandbox route as
  the fallback. M6's first checklist item is satisfied for Void 1.14.0.
- Billing is accepted as documented (`.info()` unbilled; transformations free to 5,000 unique
  a month on Images Free, then $0.50 per 1,000 on Paid). Record it in SPEC 12 when M6 starts.

### 4.4 Not confirmed

- Resonite's texture LZMA framing, and which Crunch fork and file layout it reads. Neither
  matters now: LZMA makes no Resonite promise and Crunch is deferred.
- Any engine other than Unity, Godot, Babylon.js and Resonite taking LZMA-wrapped textures. Babylon.js is documented as not doing so, from a v3.0-era page that may be out of date.
- LZMA and Crunch timing on `standard-4`; whether `lp`/`pb` tuning helps block data.
- That the Unity fork builds on Debian trixie.
- Whether `.info()` reads the formats the roadmap expects beyond a 1x1 PNG, and its billing
  in practice.
- The Resonite hand test of DDS import (TODO) is separate from these decisions.

### 4.5 Sources read (all 2026-12-11)

- Resonite wiki: Asset variant, Texture compression formats, DataTree, AnimX (raw wikitext through `wiki.resonite.com`).
- xz: `src/xz/xz.1` and `doc/lzma-file-format.txt` from the tukaani-project/xz repository; Debian xz-utils version list.
- Unity manual: AssetBundle compression and caching page, Texture format by platform page.
- Babylon.js: multi-platform textures page (supplied and read by the Operator).
- Godot: `core/io/compression.h` and `core/io/file_access_compressed.h` on `master`.
- Crunch: README, `license.txt`, `CHANGELOG.md`, `inc/crnlib.h` and `crnlib/Makefile` on the Unity fork's `unity` branch; GitHub metadata for both repositories.
- Void 1.14.0 npm package: `docs/integrations/cloudflare.md`, `docs/reference/config.md`, `docs/guide/type-safety.md`, `dist/wrangler-CrbVr71-.mjs`, `dist/route-types-DlzMqWRS.mjs`.
- Cloudflare Images: binding page and pricing page.
- Operator's scratch test of the images binding (section 3.4) and the Unity 2020.1 manual's Crunch notes (section 4.2), reported by the Operator, not re-read by me.
