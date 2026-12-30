# Paparazzi

A texture conversion service for your own Cloudflare account. Send an image, get back
a GPU-compressed texture (BC1 to BC7, BC6H, ASTC, ETC, ASTC HDR) as DDS or KTX2. Works
over an HTTP API and as an MCP server for AI clients. Free software under
AGPL-3.0-or-later.

**Status:** early, version 0.0.0 (no release tagged). M1 (end to end), M2 (ownership
checks, per-owner job cap, API keys and MCP OAuth through Bouncer, golden-output tests),
M4 (prepare step), M5 (presets, several outputs, LZMA) and M6 (inspect, preview, signed
links) are built and deployed. Pricing (M3), Crunch and Basis Universal outputs are not.
Every route but health, formats and presets needs a caller: either a Bouncer API key or
OAuth sign-in, or, for self-hosting, a token signed with your `JWT_SECRET`. The root (`/`)
is a public landing page. See `docs/SPEC.md` for the design and `docs/roadmap/v1.md` for
the plan.

KIFF runs one deployment at <https://paparazzi.kiff.website>. Its root (`/`) is a public
landing page (`pages/index.svelte`); the API and MCP endpoint are under `/api`. Health,
formats and presets are open, everything else needs a key or token.

## Requirements

- Node.js 24.22 or later 24.x, or 26.12 or later (Void refuses Node 25)
- Docker (Void builds the converter image for local development and deploys)
- A Cloudflare account on Workers Paid with Containers access

## Run it locally

```sh
npm install
npm run dev        # http://localhost:5173
npm run check      # format, lint, and type checks (Vite+)
npm test           # unit tests
```

Put `JWT_SECRET` (at least 32 random bytes) in `.env`; make a token with
`node --env-file=.env scripts/mint-token.ts <caller> [days]`.

### On Windows

Void runs the sandbox locally only in WSL. Install Ubuntu in WSL with Node 24.22+ or 26.12+ (nvm
works), `build-essential` and `rsync`, and turn on Docker Desktop's WSL integration.
Only the dev server runs there; edit, use git, check and test on Windows. The helper
keeps a WSL-native copy in `~/paparazzi` and `--watch` re-syncs it every 2 seconds:

```sh
MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/<drive>/<path-to>/paparazzi/scripts/wsl-run.sh 'npm ci'
MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/<drive>/<path-to>/paparazzi/scripts/wsl-run.sh --watch 'npx vp dev --host 0.0.0.0'
wsl.exe -d Ubuntu -e pkill -f 'wsl-run.sh --watch'   # stop it
```

If `localhost:5173` does not answer from Windows, use the WSL address
(`wsl.exe -d Ubuntu -e hostname -I`).

## Deploy

```sh
npx wrangler r2 bucket create paparazzi-uploads    # Void does not create buckets
npx wrangler r2 bucket create paparazzi-outputs
npx void secret put JWT_SECRET
# Signed links for MCP clients: a random value of its own, never shown on screen.
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" | npx void secret put LINK_SIGNING_SECRET
npm run deploy                                     # retry once if the image push fails
```

Before the first deploy, make the committed KIFF settings your own:

- In `void.config.ts`, set `cloudflare.account_id` to your Cloudflare account ID, and
  change the `routes` pattern from `paparazzi.kiff.website` to your own hostname (the
  zone must be on your account). If you use Bouncer, `BOUNCER_APP_URL` must be the same
  origin.
- Delete `void.lock.json`. It records KIFF's account and database. Your first deploy
  writes a new one; commit it to your copy.

### Deploy from a new machine or CI

`void.lock.json` and `void.config.ts` hold everything that identifies the deployment,
so nothing is copied by hand and neither `void account login` nor `void cloudflare login`
is needed. Docker must be running, because the deploy builds the converter image. Set
these in the environment, then run `npm ci` and `npm run deploy`:

| Variable                       | Value                                                                      |
| ------------------------------ | -------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`         | A token for the pinned account that can edit what the app uses             |
| `CLOUDFLARE_WORKERS_SUBDOMAIN` | The account's workers.dev subdomain (`my-team`), since `workers_dev` is on |

`CLOUDFLARE_ACCOUNT_ID` is not needed: the account is pinned. Worker secrets set with
`void secret put` stay on the Worker between deploys. If a deploy changes
`void.lock.json`, commit the change.

### Deploy on merge

`.github/workflows/deploy.yml` runs on every push to `main`: the CI checks, then
`npm run deploy`, which also applies pending database migrations. It reads from a GitHub
Environment named `production`:

| Name                           | Kind     |
| ------------------------------ | -------- |
| `CLOUDFLARE_API_TOKEN`         | Secret   |
| `CLOUDFLARE_WORKERS_SUBDOMAIN` | Variable |

Without the token the deploy job is skipped with a notice. Restrict the environment to
the `main` branch. Required reviewers are optional; the workflow asks twice per run,
once to look for the token and once to deploy.

Then apply the R2 lifecycle rules (`infra/r2/README.md`). Retention periods live in
`server/services/results/retention.ts`.

When you switch the deployment to Bouncer mode (`BOUNCER_AUTH_URL` and
`BOUNCER_APP_URL` both set), remove the JWT secret from production:

```sh
npx void secret delete JWT_SECRET
```

With it gone, no hand-minted token can authenticate again, and an accidental unsetting
of the Bouncer URLs can never quietly return the API to token mode. Setting exactly
one of the two Bouncer URLs is never a working configuration: every protected route
answers 503 `auth_unavailable` until both are set or both are unset.

### Signed links

An MCP client that signs in with OAuth cannot put its token into a shell command. With
`LINK_SIGNING_SECRET` set, the MCP tools return upload and download URLs that carry a
signature, work without a header and expire after 15 minutes (`docs/SPEC.md` 7.2).
Set it in both auth modes, as shown above. Without it, or with fewer than 32
characters, the URLs need the `Authorization` header.

Self-hosting notes:

- Use a value of its own, not a copy of `JWT_SECRET`. For local development add it to
  `.env`.
- Anyone holding a link can use it until it expires. Replacing the secret ends every
  link at once.
- The signature is in the query string. Workers Logs are off: `void.config.ts` has no
  `observability` block. If you opt in, in the config or the dashboard, set both
  together: `observability: { enabled: true, redact_query_string: true }`. Logging
  without the redaction stores working links. A live tail (`void project logs`) may
  show full URLs. If a proxy or log service of yours sits in front, drop query strings
  there too.

In Bouncer mode the MCP endpoint speaks OAuth discovery: `/api/mcp`'s 401s carry a
`WWW-Authenticate` challenge pointing at
`/.well-known/oauth-protected-resource`, the public document naming the auth server
and the two scopes, and a caller holding neither scope gets 403
`error="insufficient_scope"`. Token mode has no OAuth: the metadata route answers
404, and MCP clients send the minted token as their Authorization header.

## Metrics

Metrics are off unless you turn them on. With no configuration Paparazzi records nothing,
makes no extra network call and needs no extra Cloudflare resource. There is no KIFF
endpoint: what you turn on writes only to your own account.

To turn them on, using [Workers Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/):

1. Enable Analytics Engine on your Cloudflare account. A deploy with the bindings below
   fails with code 10089 until it is.
2. In your own copy, add two datasets to the `cloudflare` block of `void.config.ts`. Do
   not send this change upstream.

   ```ts
   analytics_engine_datasets: [
     { binding: "METRICS", dataset: "paparazzi_events" }, // product events
     { binding: "METRICS_OPS", dataset: "paparazzi_ops" }, // operational events
   ],
   ```

3. `npx void secret put KIFF_METRICS` with the value `analytics-engine`, then deploy.
4. Check `/api/health`. A `metrics` field there says what is missing.

`KIFF_METRICS=console` needs no binding and writes events to the log; use it in `.env` for
local work. On a deployed Worker it writes to Workers Logs, where they are on.

| Event               | What it holds                                                              | Dataset |
| ------------------- | -------------------------------------------------------------------------- | ------- |
| `job_finished`      | status, output format, source kind, HTTP or MCP, output number, time taken | product |
| `job_rejected_cost` | quality                                                                    | product |
| `queue_wait`        | got a sandbox or gave up, seconds waited                                   | ops     |

No organization, user, key, upload or job ID, file name or content is recorded. Sandbox
seconds are not a metric: they are stored on the job for billing. The queries that answer
one question each are in [`infra/analytics/`](infra/analytics/README.md).

## Test it

```sh
node scripts/fetch-fixtures.ts                            # test images into test/fixtures/
node scripts/smoke-image.ts                               # tool chains, plain Docker
node scripts/golden.ts                                    # outputs unchanged? (also weekly in GitHub Actions)
node scripts/smoke-convert.ts <base-url>                  # every lane through the API
node scripts/smoke-mcp.ts <base-url>                      # one job through MCP
node scripts/smoke-mcp-oauth.ts                           # sign-in through a local Bouncer
```

`smoke-convert.ts` and `smoke-mcp.ts` take an API key in `PAPARAZZI_API_KEY`; in token
mode, run them with `node --env-file=.env` instead. `smoke-mcp-oauth.ts` needs a local
Bouncer and the settings listed at its top; `scripts/local-key.ts` makes a key there.

`scripts/bench-production.ts` times conversions on a deployment for the cost table.

## How it works

The client uploads an image in parts through the Worker into R2 and submits a job. A
queue consumer starts a Cloudflare Sandbox (a container, no network) holding ctt for
most textures, basisu for HDR, and libvips for animated and newer image formats. The
job reads the image's size, refuses work that cannot finish in time, converts, and
streams the result to a second R2 bucket. A cron fails stuck jobs and marks old files
expired. The HTTP routes and MCP tools are listed in `docs/SPEC.md` section 7.

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report
vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Licence

Paparazzi is free software under the GNU Affero General Public License, version 3 or
later (`AGPL-3.0-or-later`). See [LICENSE.md](LICENSE.md). If you run a modified copy as
a network service, the AGPL requires you to offer your users its source.
