# The converter image: ctt, basisu and libvips in one Void Sandbox.
# See docs/SPEC.md sections 2 (tools), 4 (why one image) and 5.2 (this file).
# Void builds this with Docker on `vp dev` and `void deploy`.
# Cloudflare Containers run linux/amd64 only. The FROM lines carry no --platform flag
# (Docker warns about constant values), so build on an amd64 host, or pass
# `--platform linux/amd64` to `docker build` elsewhere.
# After changing any version or build flag, build the image and run `node scripts/golden.ts`.

# ---------------------------------------------------------------------------
# Stage 1: ctt, the SDR encoder. Needs Rust 1.90+ and a C++ compiler.
# The Intel ISPC kernels ship prebuilt for linux-x86_64, so ISPC is not needed.
# Built on Debian trixie so its glibc matches the runtime stage.
# ---------------------------------------------------------------------------
FROM rust:1.90-trixie AS ctt
ARG CTT_VERSION=0.6.1
RUN cargo install ctt-cli@${CTT_VERSION} --locked --root /opt/ctt

# ---------------------------------------------------------------------------
# Stage 2: basisu, the HDR encoder. CMake and a C++17 compiler.
# Pinned to a master commit because the flags in docs/SPEC.md 2.2 come from
# master's help text (tool version 2.50.0), which is newer than the v2_50 tag.
# ---------------------------------------------------------------------------
FROM debian:trixie-slim AS basisu
ARG BASISU_COMMIT=073eb6a0a34a23d77e75e54f41dcd9653a52da83
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git cmake g++ make \
 && rm -rf /var/lib/apt/lists/*
RUN git init /src \
 && git -C /src fetch --depth 1 https://github.com/BinomialLLC/basis_universal.git ${BASISU_COMMIT} \
 && git -C /src checkout FETCH_HEAD
# SSE 4.1 on: M0 found SSE 4.1 and AVX2 on Cloudflare container hosts (docs/SPEC.md 11).
# CMake leaves BASISU_SSE off by default on Linux.
RUN cmake -S /src -B /build -DCMAKE_BUILD_TYPE=Release -DBASISU_SSE=TRUE \
 && cmake --build /build -j"$(nproc)"
# VERIFY in M0: where the CMake build puts the binary. Search both likely places.
RUN install -D "$(find /build /src/bin -type f -name basisu -perm -u+x 2>/dev/null | head -n 1)" /opt/basisu/bin/basisu

# ---------------------------------------------------------------------------
# Stage 3: runtime. Void's default sandbox base image, so the Sandbox helper
# and Node match what Void expects.
# ---------------------------------------------------------------------------
FROM node:26.12.1-trixie-slim

# libvips for animated GIF/WebP and AVIF; djxl (libjxl-tools) for JPEG XL, because
# VIPS_BLOCK_UNTRUSTED below blocks libvips's own JXL loader (docs/DECISIONS.md);
# xz for the opt-in LZMA wrapper.
# --no-install-recommends keeps the image small and keeps out libheif's GPL x265 plugin.
# No fuse3 or s3fs: Void cannot mount R2 in a sandbox, so files are streamed by the
# Worker instead (docs/SPEC.md 5.4, docs/DECISIONS.md 2026-11-06).
RUN apt-get update \
 && apt-get install -y --no-install-recommends libvips-tools libjxl-tools xz-utils \
 && rm -rf /var/lib/apt/lists/*

COPY --from=ctt /opt/ctt/bin/ctt /usr/local/bin/ctt
COPY --from=basisu /opt/basisu/bin/basisu /usr/local/bin/basisu

# The Sandbox helper must match Void's Sandbox SDK version: 1.0.3 at Void 1.14.0.
# Compare with node_modules/void/sandbox.Dockerfile on every Void upgrade.
COPY --from=docker.io/cloudflare/sandbox:1.0.3 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim

# Our own small helpers, run with Node's built-in TypeScript support. The cubemap
# splitter feeds ctt's cubemap faces to basisu (docs/SPEC.md 3.3); image-size reads the
# dimensions of the inputs libvips will not read, for the cost check (SPEC 8);
# extract-dds-level takes one mip level out of a DDS for the preview (SPEC 7.3).
COPY tools/ /opt/paparazzi/tools/

# Block every libvips loader marked untrusted. We only pass formats we have sniffed.
ENV VIPS_BLOCK_UNTRUSTED=1

# Fail the build early if a tool is missing or cannot start.
RUN ctt --version && vips --version && djxl --version && test -x /usr/local/bin/basisu \
 && command -v jxlinfo >/dev/null \
 && (node /opt/paparazzi/tools/split-cubemap-dds.ts 2>/dev/null; test $? -eq 2) \
 && (node /opt/paparazzi/tools/image-size.ts 2>/dev/null; test $? -eq 2) \
 && (node /opt/paparazzi/tools/extract-dds-level.ts 2>/dev/null; test $? -eq 2) \
 && (node /opt/paparazzi/tools/thumbnail.ts 2>/dev/null; test $? -eq 2)

WORKDIR /workspace
# The sandbox must not run a server; Void drives it through the helper.
CMD ["sleep", "infinity"]
