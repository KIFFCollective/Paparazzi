# Paparazzi

A texture conversion service for your own Cloudflare account. Send an image, get back
a GPU-compressed texture (BC1 to BC7, BC6H, ASTC, ETC) as DDS or KTX2. Works over an
HTTP API and as an MCP server for AI clients. Free software under AGPL-3.0-or-later.

**Status:** M0 (the Test shot) in progress. Every conversion chain works locally; the
Cloudflare deploy is next.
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

### On Windows

Void runs the sandbox locally only in WSL. Install Ubuntu in WSL with Node 24.21+
(nvm works), `build-essential` and `rsync`, and turn on Docker Desktop's WSL
integration for it. Then run commands through the sync helper, which keeps a
WSL-native copy in `~/paparazzi`:

```sh
MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/x/X/paparazzi/scripts/wsl-run.sh 'npm ci'
MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/x/X/paparazzi/scripts/wsl-run.sh 'npx vp dev'
```

The dev server is reachable from Windows at http://localhost:5173.

## Test the converter

```sh
node scripts/fetch-fixtures.ts            # CC0 test images into test/fixtures/
node scripts/smoke-image.ts               # tool chains in the image, plain Docker
node scripts/smoke-convert.ts             # the same through the running app's sandbox
```

## How it works

Uploads land in an R2 bucket. A queue consumer starts a Cloudflare Sandbox (a
container) holding three tools: ctt for most textures, basisu for HDR, and libvips for
animated and newer image formats. The result goes to a second R2 bucket.
