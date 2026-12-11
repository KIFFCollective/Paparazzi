# Golden corpus: outputs that differ by CPU

2026-12-11. Why the first GitHub run of the golden corpus failed, and why the fix records
exact per-CPU variants instead of adding a tolerance. The decision is in
`docs/DECISIONS.md` (2026-12-11).

## What failed

GitHub run 48743788124 (runner CPU: AMD EPYC 7763, Zen 3) failed 16 of 90 cases with
"texture data differs". The same commit passes on the maintainer's PC (AMD Ryzen 7
9800X3D, Zen 5). All 16 are ctt outputs:

- BC7 (ctt's default BC7 encoder, bc7e): `format-bc7`, `quality-bc7-fast`, `no-mipmaps`,
  `odd-bc7`, `linear-source`, `premultiplied`, `animation-first`, `mip-ctt-catmull-rom`,
  `mip-ctt-gaussian`, `mip-ctt-lanczos3`, `ktx2-zstd`, `ktx2-zlib`.
- 16-bit and float uncompressed, from the 8-bit sRGB PNG: `format-r16unorm`,
  `format-rgba16unorm`, `format-rg16float`, `format-rgba32float`.

Nothing from basisu, libvips or djxl differed, and no ctt BC1 to BC6H, ETC, EAC, ASTC or
8-bit output differed.

## Cause: ctt chooses SIMD code at run time

Not nondeterminism, and not a toolchain or image difference:

| Check                                                                     | Result                                                                                  |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Same runner, two corpus runs (run 48745966818)                            | All 90 output files byte-identical between the runs; the same 16 cases fail both times. |
| Local, two runs                                                           | 90 of 90 pass both times.                                                               |
| `ctt` binary sha256, runner and local                                     | `c712741412f2...0bb2`, the same.                                                        |
| `basisu` binary sha256                                                    | `bc1457faa286...518b`, the same.                                                        |
| Runtime packages (libvips42t64, libjxl0.11, libc6, libgcc-s1, libstdc++6) | Same versions in both images.                                                           |
| Tool version lines                                                        | Same (the corpus prints both lists when they differ; it printed nothing).               |
| CPU flags                                                                 | Runner: `avx2 fma f16c`, no AVX-512. Local: AVX-512 (Zen 5).                            |

The ctt 0.6.1 source shows two run-time dispatchers, neither of which can be overridden by
a flag or an environment variable:

- `fearless_simd` 1.2.0 `Level::new()` picks `Avx512` (only with the full Ice Lake feature
  set), `Avx2`, SSE4.2 or a fallback, once per process. ctt's load, store, sRGB, alpha
  and mip kernels run through it, with vector widths and approximations that differ by
  level (ctt's benches show, for example, an AVX-512 sRGB path built on `rsqrt14`).
- The prebuilt Intel ISPC kernels (`libkernel.a` in ctt-intel-texture-compressor-prebuilt)
  hold `sse2`, `sse4`, `avx2` and `avx512skx` versions of every entry point and pick one
  by CPUID.

So an AVX2 CPU and an AVX-512 CPU run different code for the same image. Each is
deterministic on its own.

## How big the differences are

Runner output against local output, all mip levels. BC7 decoded to 8-bit RGBA (basisu's
own unpack, checked to match Pillow's BC7 decoder bit for bit); errors are in 8-bit steps
per channel R, G, B, A.

| Case                                                  | Differing bytes      | Differing texels                 | Max error                  | Mean error              |
| ----------------------------------------------------- | -------------------- | -------------------------------- | -------------------------- | ----------------------- |
| format-bc7 (also premultiplied, ktx2-zstd, ktx2-zlib) | 45 / 5488            | 268 / 5461 (levels 0 and 1 only) | 4 2 5 0                    | 0.010 0.006 0.136 0     |
| quality-bc7-fast                                      | 15 / 5488            | 48 / 5461                        | 3 2 4 1                    | 0.011 0.004 0.017 0.001 |
| no-mipmaps                                            | 32 / 4096            | 224 / 4096 (14 blocks)           | 0 0 5 0                    | 0 0 0.156 0             |
| odd-bc7 (30x22)                                       | 76 / 1056            | 291 / 867                        | 4 2 5 0                    | 0.088 0.037 0.917 0     |
| linear-source                                         | 37 / 5488            | 238 / 5461                       | 4 2 5 0                    | 0.005 0.003 0.119 0     |
| animation-first                                       | 8 / 1424             | 4 / 1367                         | 1 1 1 0                    | 0.001 0.001 0.002 0     |
| mip-ctt-catmull-rom / gaussian / lanczos3             | 41 / 51 / 42 of 5488 | 246 / 301 / 252                  | 4 2 5 0 (gaussian 4 0 5 0) | up to 0.15 (blue)       |

| Case               | Differing values | Max difference                         |
| ------------------ | ---------------- | -------------------------------------- |
| format-r16unorm    | 35 of 5461       | 1 step of 65535                        |
| format-rgba16unorm | 101 of 21844     | 1 step of 65535                        |
| format-rg16float   | 1 of 10922       | 1 ULP of half float                    |
| format-rgba32float | 11411 of 21844   | 8 ULP (4.2e-7 absolute, values 0 to 1) |

Level 0 of the BC7 outputs differs while the 8-bit `rgba8unorm` output is identical, so
the BC7 difference comes from the encoder's block choices (bc7e through ISPC), not from
its input. The blue channel carries most of it, as expected from bc7e's perceptual
weights (blue 16 against green 64).

## Result on GitHub

- Run 48749902769 (EPYC 7763) recorded the variants with `--add-variant`: exactly the 16
  cases above, each byte-identical to the two earlier runs on that CPU.
- Run 48751904848 (AMD EPYC 9V45, Zen 5, AVX-512): 90 of 90 match the golden data
  directly, with no variant. Two different AVX-512 CPUs give the same bytes.
- Run 48753346861 (EPYC 7763): 90 of 90 pass; the 16 cases match the recorded variant.

## Why not a tolerance on decoded pixels

A tolerance wide enough for the CPU difference would have to allow 5 steps on BC7,
1 step on 16-bit unorm, 1 ULP on half floats and 8 ULP on floats. That would hide a real
tool upgrade. Evidence, all on the local CPU with the current image and only the ctt
version changed:

- ctt 0.6.0 against 0.6.1: all 90 cases byte-identical, so nothing to learn.
- ctt 0.5.0 against 0.6.1: 13 cases differ, plus 3 failures (0.5.0 has no
  `equirectangular` layout). In the four 16-bit and float cases the upgrade changed
  r16unorm by at most 1 step (40 values), rgba16unorm by at most 1 step (144 values),
  rg16float by 1 ULP (1 value) and rgba32float by up to 12 ULP. The first three are
  inside the tolerance the CPU difference needs, so a tolerance would pass a real
  upgrade. Exact comparison fails it.

A quality change in BC7 is far outside 5 steps (same CPU, against the `basic` output):

| Change                            | Max error R G B A | Mean error R G B A  |
| --------------------------------- | ----------------- | ------------------- |
| quality `fast` instead of `basic` | 91 57 119 17      | 1.83 1.65 1.64 0.11 |
| quality `high` instead of `basic` | 170 103 173 20    | 7.34 3.72 7.03 0.15 |
| encoder bc7f instead of bc7e      | 172 135 178 27    | 9.07 7.50 8.86 0.62 |
| encoder intel instead of bc7e     | 162 127 169 33    | 9.23 5.01 9.30 0.57 |

So a BC7 tolerance would catch a different preset or encoder, but not a small bc7e
change, and the 16-bit and float tolerances would not catch the 0.5.0 change at all.
Exact digests for each CPU kind keep zero tolerance and need no decoder in the corpus.

## Why not pin the SIMD level

Neither dispatcher has an override. Pinning would mean building ctt with a patched
`fearless_simd` and building the ISPC kernels from source for one target (an ISPC
compiler in the image build). That changes the production encoder and its speed, so it
is a maintainer decision (`docs/TODO.md`). It would also make production outputs the
same on every Cloudflare host, which today they are not (next section).

## Production

Cloudflare container hosts are not all the same CPU. M0 saw one AMD EPYC with AVX2
(SPEC section 11); a host with AVX-512 would make the BC7 and 16-bit or float outputs
above differ by the same small amounts. The pixels are equally good either way; only the
bytes differ. This matters only if anyone expects byte-identical repeat conversions.

## Reproducing

The measurements came from a scratch script: decode both outputs (BC7 with Pillow or
`basisu -unpack`, the rest read raw), then compare per channel. It is not committed: the
corpus itself compares digests only.
