# Paparazzi

A texture conversion service for your own Cloudflare account. Send an image, get back
a GPU-compressed texture (BC1 to BC7, BC6H, ASTC, ETC) as DDS or KTX2. Works over an
HTTP API and as an MCP server for AI clients. Free software under AGPL-3.0-or-later.

**Status:** planning done, M0 (the Test shot) about to start. Nothing converts yet.
See `docs/SPEC.md` for the design and `docs/roadmap/v1.md` for the plan.

## Requirements

- Node.js 24.21 or newer
- Docker (Void builds the converter image for local development and deploys)
- A Cloudflare account on Workers Paid with Containers access

## Run it locally

```sh
npm install
npm run dev        # http://localhost:5173
npm run check      # format, lint, and type checks (Vite+)
npm test           # unit tests
```

## How it works

Uploads land in an R2 bucket. A queue consumer starts a Cloudflare Sandbox (a
container) holding three tools: ctt for most textures, basisu for HDR, and libvips for
animated and newer image formats. The result goes to a second R2 bucket.
