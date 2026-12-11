# Sign-in and API keys through Bouncer

Research and plan, 2026-12-10. Nothing here is built. The Operator decided that Paparazzi
uses Bouncer, KIFF's own sign-in service (auth.kiff.website, repo `KIFFCollective/Bouncer`),
for sign-in and API keys, instead of adding `@better-auth/api-key` and Better Auth's
`mcp()` plugin to Paparazzi. This document replaces the auth part of SPEC section 9 and the
first M2 checklist item once the Operator accepts it. The decisions are in section 10.

Read at Paparazzi `origin/main` `3e8f7bd` and Bouncer `origin/main` `6e30ec6`. Tags:

- **[BNC]** read in the Bouncer repository (code or docs) at `6e30ec6`
- **[BA]** read in `@better-auth/oauth-provider` 1.7.29 type definitions, the version
  Bouncer runs
- **[MCP]** read in the MCP authorization spec, version 2025-11-25, on 2026-12-10
- **[CODE]** read in this repository
- **[UNVERIFIED]** believed true, not checked against a primary source this session

## 1. Summary

- Bouncer already does almost everything Paparazzi needs: one login, user and
  organization API keys (`bnc_…` sent as `Authorization: Bearer`), an OAuth 2.1 provider
  that issues short-lived JWT access tokens for a named app, and a small kit that turns any
  of these into one `Principal` and answers `can(principal, resource, action)` [BNC].
- Paparazzi then adds no auth module of its own: no Better Auth, no users table, no key
  table, no passwords (Bouncer TECH_STACK 8.7) [BNC]. The only new dependency is the kit
  and its one runtime dependency, `jose`.
- Three things are missing for Paparazzi: Paparazzi permissions in Bouncer's shared
  permission catalog, a way for MCP clients to register themselves (dynamic client
  registration is off today), and installable kit packages (nothing is published yet;
  publishing is deferred) [BNC]. Section 6 lists every Bouncer change.
- The owner of uploads and jobs becomes `principal.id`, which is what Bouncer says apps
  must key data on. Today's owner is the `sub` of a hand-minted HS256 JWT. Files live at
  most 7 days, so no data migration is needed (section 5).
- Self-hosters keep a simple built-in token mode and never contact KIFF (section 7).
  Nothing in this plan sends analytics; metrics stay opt-in (section 8).

## 2. What Bouncer provides today

| Area                                  | State on `main`                                                                                                                                                                                                                                                                                                                                                   | Source                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| User sign-in                          | Email and password, plus Google, GitHub and Bluesky (atproto) sign-in and linking. Live on auth.kiff.website. IndieAuth and Mastodon planned (M6 S4, S5)                                                                                                                                                                                                          | [BNC] roadmap M1, M6                          |
| Sign-up                               | Invite only. An invitation link, or the one-time setup token for the first admin. No email sending yet                                                                                                                                                                                                                                                            | [BNC] SPEC 8, TODO                            |
| Organizations and roles               | Better Auth organizations. Roles `owner`, `admin`, `member` map to permissions through one role map in `core`                                                                                                                                                                                                                                                     | [BNC] `core/src/roles.ts`                     |
| Sessions                              | One cookie on `.kiff.website`, validated live by the auth server (`/api/principal`); cookie cache off so sign-out is immediate                                                                                                                                                                                                                                    | [BNC] SPEC 9, 10                              |
| API keys                              | User keys and organization keys, created, listed and revoked on the keys page. Prefix `bnc_`, hashed at rest, shown once, optional expiry (max 365 days), 1000 requests a minute per key, audit entries on create and revoke. A user key's permissions are intersected with the owner's current role at every check                                               | [BNC] M3, `api-key-config.ts`, `key-rules.ts` |
| OAuth provider                        | `@better-auth/oauth-provider` 1.7.29. Authorization code with PKCE, consent page, `client_credentials` for machine clients with admin-assigned scopes. Access tokens are RFC 9068 JWTs (`typ: at+jwt`) valid 15 minutes, only issued when the request names a `resource` listed in `AUTH_OAUTH_RESOURCES`. Discovery at `/.well-known/oauth-authorization-server` | [BNC] M4, `oauth-config.ts`                   |
| Client registration                   | Admin only, on the clients page. Dynamic client registration is off (`allowDynamicClientRegistration: false`)                                                                                                                                                                                                                                                     | [BNC] `oauth-config.ts`, DECISIONS 2026-11-13 |
| Permissions                           | `resource:action` strings. Every catalog entry is also an OAuth scope. User tokens carry `entitlements` (role permissions) and the kit intersects them with the token's scopes                                                                                                                                                                                    | [BNC] SPEC 10                                 |
| Kit (`@kiffcollective/bouncer-kit`)   | `createKit({ authUrl, issuer, audience })`, `verify`, `authenticate` (tells 401, 403 and 503 apart), `can`, `requirePermission` Hono middleware, CSRF Origin check for cookie writes. Bearer `bnc_…` and cookies are checked by calling the auth server; JWTs are checked locally against the JWKS. No per-isolate cache yet                                      | [BNC] `packages/kit`                          |
| Core (`@kiffcollective/bouncer-core`) | `Principal` type, catalog, role map, claim names. No dependencies                                                                                                                                                                                                                                                                                                 | [BNC] `packages/core`                         |
| Packages on npm                       | None. Both are version `0.0.0` with `workspace:*` links. Publishing is M5 and is deferred                                                                                                                                                                                                                                                                         | [BNC] README, roadmap M5                      |
| Billing server                        | Built (U1, manual adapter), not deployed. Credits with reserve, commit and release fit Paparazzi's sandbox seconds                                                                                                                                                                                                                                                | [BNC] SPEC 18                                 |
| Metrics                               | Planning only. Off unless `KIFF_METRICS` is set; self-hosted copies send nothing (D40, D45)                                                                                                                                                                                                                                                                       | [BNC] SPEC 19                                 |

Open Bouncer items that matter here [BNC] TODO:

- M4's last check is still open: the Operator has not yet confirmed a production token
  for one app being accepted by that app.
- A person in several organizations with none active gets a token with no role
  permissions (the provider's organization choice page is not built).
- Outside sign-in (Google, GitHub, Bluesky) is not offered on the login page during an
  OAuth authorization, only email and password.

### What the `Principal` looks like

| Credential           | `id`            | `kind`   | `ownerUserId` | `orgId`                         | Permissions                     |
| -------------------- | --------------- | -------- | ------------- | ------------------------------- | ------------------------------- |
| Session cookie       | user id         | `user`   | null          | active or only organization     | from roles                      |
| User API key         | owning user id  | `apiKey` | user id       | organization chosen at creation | key permissions ∩ owner's roles |
| Organization API key | key id          | `apiKey` | null          | the organization                | key permissions                 |
| OAuth user token     | user id (`sub`) | `user`   | null          | `org_id` claim                  | scopes ∩ `entitlements`         |
| Machine token        | client id       | `client` | null          | null                            | admin-assigned scopes           |

## 3. How HTTP callers authenticate

1. A person signs in on auth.kiff.website and creates an API key on the keys page,
   choosing an organization, the Paparazzi permissions, and an expiry.
2. A script sends `Authorization: Bearer bnc_…` on every Paparazzi request, including
   each multipart part `PUT`.
3. Paparazzi's middleware calls `kit.authenticate(request)`. The kit posts the key to
   `https://auth.kiff.website/api/principal` and gets the principal back, or an error.
4. The route checks the permission (`can`) and the service checks ownership (`owner`).

Errors map onto Paparazzi's existing error shape:

| Kit result                                           | Paparazzi response                             |
| ---------------------------------------------------- | ---------------------------------------------- |
| No credential                                        | 401 `unauthorized`                             |
| Bad, revoked or expired key or token; wrong audience | 401 `unauthorized`                             |
| Valid principal without the permission               | 403 `forbidden` (new code)                     |
| Auth server unreachable                              | 503 `auth_unavailable` (new code); fail closed |

OAuth access tokens issued for Paparazzi are also accepted on the HTTP API (same
audience, section 4). Session cookies only reach Paparazzi if it runs on a `kiff.website`
subdomain; they matter only for a future dashboard (decision 10.6).

Cost of a key check: one call from Paparazzi to the auth server and one D1 write there
(the key's request count) per request [BNC] `api-key-config.ts`. A 1 GiB upload in
100 MiB parts is about a dozen checks, which is fine. Bouncer lists Worker service
bindings for this call as unverified.

## 4. How MCP clients authenticate

The MCP spec requires the following of an MCP server and its authorization server [MCP]:

- The server serves OAuth Protected Resource Metadata (RFC 9728) naming its
  authorization server, at `/.well-known/oauth-protected-resource` or the path form
  (`/.well-known/oauth-protected-resource/api/mcp`), and points to it from the
  `WWW-Authenticate` header of every 401. It should also put the needed `scope` there.
- Clients send the RFC 8707 `resource` parameter, the server's canonical URI. An origin
  alone (`https://mcp.example.com`) and a path (`https://mcp.example.com/mcp`) are both
  valid.
- The server must reject tokens whose audience is not itself, and must not pass tokens on.
- Clients prefer, in order: a pre-registered client id, a Client ID Metadata Document
  (CIMD) if the authorization server advertises it, then dynamic client registration
  (DCR). The spec says authorization servers SHOULD support CIMD and MAY support DCR.
- 403 for missing scope should carry `error="insufficient_scope"` and the needed `scope`.

The flow with Bouncer:

```mermaid
sequenceDiagram
    MCP client->>Paparazzi: POST /api/mcp (no token)
    Paparazzi->>MCP client: 401 WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource", scope="..."
    MCP client->>Paparazzi: GET protected resource metadata
    Note over Paparazzi: { resource, authorization_servers: [auth.kiff.website], scopes_supported }
    MCP client->>Bouncer: GET /.well-known/oauth-authorization-server
    MCP client->>Bouncer: register (DCR, section 6)
    MCP client->>Bouncer: authorize?resource=<Paparazzi>&code_challenge=...
    Note over Bouncer: login + consent (person)
    MCP client->>Bouncer: token
    Note over Bouncer: at+jwt, aud = Paparazzi, 15 minutes, refresh token with offline_access
    MCP client->>Paparazzi: POST /api/mcp, Bearer <JWT>
    Note over Paparazzi: kit checks signature, iss, aud, exp, typ locally
    MCP client->>Paparazzi: PUT /api/uploads/:id/parts/:n, same Bearer
    Note over Paparazzi: HTTP API
```

The last line matters: MCP clients send file parts over HTTP (SPEC 7) [CODE], so the
token must work on the HTTP routes too. That is why the plan uses one audience for the
whole app (decision 10.3).

What Bouncer already does for this [BNC]: discovery, PKCE, `resource` required, JWT
access tokens for a listed resource, consent. Better Auth 1.7.29 accepts native loopback
redirect URIs on any port (`http://127.0.0.1:PORT/callback`), which local MCP clients use
[BA]. What it does not do: let an unknown MCP client register (section 6, change B2).

MCP clients that let the user set a header (many do) can also send a `bnc_` API key
instead of OAuth [UNVERIFIED for each client]. That works with no Bouncer change and is a
useful fallback while B2 is pending.

## 5. The owner id

Today [CODE] `server/auth.ts`: every route but health and formats needs an HS256 JWT
signed with `JWT_SECRET`, minted by `scripts/mint-token.ts`. Its `sub` is put on the
context as `caller` and stored as `owner` on uploads and jobs.

With Bouncer, `owner = principal.id`. Bouncer's contract says `id` is the only field apps
key data on [BNC] SPEC 10. In practice:

| Caller                                                 | Owner                                                                                                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Person through a session, a user key or an OAuth token | Their user id. All their keys and MCP clients share one owner, so they see each other's jobs, and the concurrency cap is per person |
| Organization key                                       | The key id. Revoking or replacing the key leaves its jobs unreachable until they expire (7 days at most)                            |
| Machine token                                          | The client id. Paparazzi refuses machine tokens until a use exists (no catalog role grants Paparazzi permissions to clients)        |

Also store `principal.orgId` on uploads and jobs (nullable). Bouncer's billing subject is
the organization (D32) [BNC], so pricing (M3) needs it, and it costs one column now.

Migration: none. Uploads expire after 2 days and results after 7 [CODE]
`retention.ts`. Rows owned by old `sub` values simply expire. Bouncer ids are random
strings, so a hand-minted `sub` cannot collide with one by accident.

Superseded in part 2026-12-11: rows with an `org_id` belong to the organization (SPEC 9).

Fit with the ownership worker: that work keys checks and caps on an `owner: string`. This
plan keeps that type and only changes where the string comes from. `caller` stays the
owner string; a new context variable carries the full principal (permissions, `orgId`).

## 6. Changes needed in Bouncer

| #   | Change                                                                                                                                                                                                                                                                                                                                              | Why                                                                                         | Size                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------ |
| B1  | Add Paparazzi permissions to `core`'s catalog and role map (decision 10.4)                                                                                                                                                                                                                                                                          | The catalog is shared by every app (D3); keys and scopes can only name catalog entries      | Small; core release                  |
| B2  | Let MCP clients register: open DCR for public native clients (`allowDynamicClientRegistration` and `allowUnauthenticatedClientRegistration`, `token_endpoint_auth_method: none`, PKCE required, application type inferred so loopback redirects work), consent always shown for them, and a sweep that deletes unused registrations (decision 10.2) | Without it only admin-created clients work, and hosted MCP clients cannot be pre-registered | Medium                               |
| B3  | Organization choice during OAuth sign-in, or a rule that picks one                                                                                                                                                                                                                                                                                  | A person in two organizations with none active gets a token with no permissions             | Medium; already an open Bouncer TODO |
| B4  | Offer Google, GitHub and Bluesky on the login page during OAuth authorization                                                                                                                                                                                                                                                                       | People who never set a password cannot finish an MCP sign-in                                | Small to medium; open Bouncer TODO   |
| B5  | Confirm `offline_access` gives public clients a refresh token, and decide its lifetime                                                                                                                                                                                                                                                              | Access tokens live 15 minutes; MCP sessions are longer                                      | VERIFY plus config                   |
| B6  | Add Paparazzi to `AUTH_OAUTH_RESOURCES` in production                                                                                                                                                                                                                                                                                               | Tokens are only issued for listed resources                                                 | Operator config                      |
| B7  | Installable kit and core for an npm project before publishing (decision 10.5)                                                                                                                                                                                                                                                                       | Nothing is on npm; Paparazzi uses npm, not pnpm                                             | Small                                |
| B8  | Finish M4's production token check                                                                                                                                                                                                                                                                                                                  | Proves the deployed OAuth path end to end                                                   | Operator, one session                |

Later, not needed to start: Worker service binding for kit calls; an optional per-isolate
cache for key checks; `@better-auth/cimd` once a Workers-safe fetcher exists (Better Auth
requires resolve-once DNS, refusing private addresses and redirects for CIMD fetches
[BA]; Bouncer TECH_STACK 8.2 says Workers cannot provide that yet [BNC]).

Bouncer is a separate repo with its own milestones. These changes are planned there by
its own sessions; this document only asks for them.

## 7. Self-hosting without our Bouncer

Paparazzi is AGPL. "No self-hosted deployment" is still only a candidate non-goal (SPEC 1).
Options:

- **A. Token mode, built in (recommended).** Keep today's gate as an auth mode: an HS256
  JWT signed with `JWT_SECRET`, owner = `sub`, all permissions. Selected by config
  (`AUTH_MODE=token`), and the default when `BOUNCER_AUTH_URL` is unset. MCP clients send
  the token as a header; there is no OAuth. Good for one person, local development and CI.
  No KIFF service is contacted.
- **B. Deploy their own Bouncer.** The auth server is a template app (D2) [BNC]. The
  self-hoster deploys it and sets `BOUNCER_AUTH_URL`, issuer and audience. Full features,
  more work, and the template still holds KIFF's Cloudflare account id in
  `void.lock.json` (open Bouncer TODO).
- **C. Any standard OAuth server.** Not offered: the kit depends on Bouncer's claims
  (`entitlements`, `bouncer_machine`) and `/api/principal`.

A, with B documented, keeps the code simple. If neither `BOUNCER_AUTH_URL` nor
`JWT_SECRET` is set, every protected route answers 503 `not_configured`, as today.

## 8. Analytics stay opt-in

- The kit sends nothing but the credential check itself. Bouncer keeps audit entries for
  key changes and sign-ins, which is security logging, not analytics [BNC].
- Paparazzi adds no telemetry in this plan. If it later uses Bouncer's metrics package, it
  follows D40 and D45: no `KIFF_METRICS` means a no-op, and self-hosted copies send
  nothing [BNC].
- Token mode (section 7 A) makes no network call to KIFF at all.
- Metrics events must never carry `orgId` or principal ids (D47) [BNC]; owner ids stay in
  Paparazzi's own D1.

## 9. Build stages

Paparazzi stages follow one milestone per session (AGENTS.md). B-numbers are Bouncer
changes from section 6.

| Stage | Where          | Work                                                                                                                                                                                                                              | Tests                                                                                                                                                                                                               | Done when                                                                                          |
| ----- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| P0    | Bouncer        | B1, B7 (and B8 by the Operator)                                                                                                                                                                                                   | Bouncer's own: catalog and role map unit tests, `pnpm pack` output installs in an npm project                                                                                                                       | Paparazzi can install kit and core and name Paparazzi permissions                                  |
| P1    | Paparazzi      | Auth adapter in `server/auth.ts`: token mode and Bouncer mode behind one `requireCaller`; `caller` = owner; principal on the context; `orgId` column; `forbidden` and `auth_unavailable` error codes; permission checks per route | Unit tests with a mocked fetch: key accepted, revoked key 401, auth down 503, missing permission 403, token mode unchanged. JWT tests sign with a local `jose` key and serve a fake JWKS, as Bouncer's kit tests do | HTTP API works with a `bnc_` key from local Bouncer and with a token-mode JWT                      |
| P2    | Paparazzi      | MCP: protected resource metadata route(s), `WWW-Authenticate` on 401, `insufficient_scope` on 403, kit on `/api/mcp`                                                                                                              | Unit tests for the metadata document and headers; wrong-audience token refused                                                                                                                                      | A token minted by local Bouncer for Paparazzi's audience calls a tool; one for demo-app is refused |
| P3    | Bouncer        | B2, B3, B4, B5                                                                                                                                                                                                                    | Bouncer's own unit tests and a smoke script that registers a public client, authorizes with PKCE and a loopback redirect, and refreshes                                                                             | An unknown MCP client can sign in end to end against local Bouncer                                 |
| P4    | Paparazzi      | `scripts/smoke-mcp-oauth.ts` walking the whole flow against local Bouncer (port 5180) and local Paparazzi; update `smoke-convert.ts` and `smoke-mcp.ts` for keys                                                                  | The smoke scripts                                                                                                                                                                                                   | Both smoke scripts pass locally                                                                    |
| P5    | Both, Operator | B6, deploy Paparazzi with `BOUNCER_AUTH_URL`, then connect a real MCP client (for example Claude Code) and run a conversion with a key                                                                                            | Manual, written steps                                                                                                                                                                                               | A real client converts a texture through OAuth, and a revoked key fails                            |

P1 and P2 can start before P3: keys work without B2, and MCP works with admin-created
clients or a header key. Ownership checks and caps (the other worker) can land before or
after P1 because the `owner: string` interface does not change.

## 10. Decisions for the Operator

### 10.1 Who can use Paparazzi

Bouncer sign-up is invite only, and a person needs an organization role to hold any
permission.

- A. Invite only: the Operator invites people into an organization. No Bouncer change.
- B. Open sign-up with a personal organization made for each new user. Large Bouncer
  change, and it touches D21 (sign-up stays closed).

**Recommendation: A** for M2. Revisit with pricing (M3).

### 10.2 How MCP clients register with Bouncer

- A. Admin creates a client per MCP app on the clients page. Works today for clients that
  accept a client id; hosted clients that expect DCR or CIMD cannot use it.
- B. Open DCR for public native clients only, PKCE required, consent always shown,
  unused registrations swept (change B2).
- C. CIMD through `@better-auth/cimd`. The MCP spec prefers it, but it needs a fetcher
  Workers cannot provide safely yet.

**Recommendation: B now, with A for clients that support it, and C later.** Registration
grants nothing by itself: the person still signs in, consents, and is limited to their
role.

### 10.3 Paparazzi's OAuth audience

- A. The origin, for example `https://paparazzi.kiff.website`, used by the HTTP API and
  `/api/mcp` alike, with metadata at the root well-known path.
- B. The MCP path, `https://paparazzi.kiff.website/api/mcp`, with a second audience or
  kit instance for the HTTP routes.

**Recommendation: A.** MCP clients upload parts over HTTP with the same token, the spec
allows an origin, and the kit checks exactly one audience. VERIFY with a real client in P5
that it accepts an origin resource for a `/api/mcp` server.

### 10.4 Paparazzi permissions and roles

- A. One resource `textures` with `read` (formats, own jobs and results) and `convert`
  (uploads and jobs). Owners, admins and members get both.
- B. The same, but members get `read` only.
- C. Finer actions (`upload`, `submit`, `download`).

**Recommendation: A.** Two actions are enough for keys that can only download versus keys
that spend sandbox time. Names are open.

### 10.5 Installing the kit before publishing

- A. Pack `core` and `kit` at a pinned Bouncer commit, commit the two tarballs under
  `vendor/`, and depend on them with `file:`; swap to npm versions when published.
- B. GitHub Packages (a private npm registry).
- C. Copy the kit source into Paparazzi.

**Recommendation: A.** No registry or tokens, easy to replace, and the code stays
Bouncer's. VERIFY in P0 that npm resolves `kit`'s dependency on `core` to the vendored
tarball. `jose` becomes a new Paparazzi dependency (needs approval under AGENTS.md).

### 10.6 Domain

- A. Move Paparazzi to `paparazzi.kiff.website` before P5. Needed only for session cookies
  (a future dashboard), and gives a stable resource URL.
- B. Stay on `workers.dev`. Keys and tokens work, but no dashboard sessions, and the
  resource URL changes if the domain moves later.

**Recommendation: A.**

### 10.7 Owner id

- A. `principal.id` as is, plus a nullable `org_id` column (section 5).
- B. Organization id as owner, so everyone in an organization sees every job.

**Recommendation: A.** It follows Bouncer's contract and keeps jobs private per person.
Sharing within an organization can be added later on top of `org_id`.

### 10.8 Self-hosting

- A. Keep token mode as the self-host and development path, and document deploying
  Bouncer for more (section 7).
- B. Bouncer only; self-hosters must deploy Bouncer.

**Recommendation: A.**

## 11. Risks

- **Auth server outage stops Paparazzi.** Every key check calls auth.kiff.website.
  Fail closed is right for a service that spends money. JWT checks keep working while the
  JWKS is cached.
- **Two repos move together.** P1 to P5 depend on Bouncer changes and releases. A
  vendored kit (10.5 A) pins the version, so a Bouncer change cannot break Paparazzi
  silently.
- **Shared catalog coupling.** Every app's permissions live in Bouncer's `core` (D3). A
  Paparazzi permission change needs a Bouncer release. Accepted by Bouncer's design.
- **Open DCR abuse.** Anyone can register a client. Mitigations: public clients only,
  consent always shown, no `client_credentials`, rate limits, and a sweep of unused
  clients. A registered client gets nothing without a person's sign-in.
- **Frozen token claims.** A demoted user keeps their old permissions for up to 15
  minutes through OAuth tokens (D5). Keys are checked live.
- **Key check cost.** One D1 write on the auth server per request with a key. Fine at
  current volume; Bouncer flags it to revisit.
- **MCP client variety.** Clients differ in how they handle origin resources, loopback
  ports and refresh. P5 tests at least one real client; others are [UNVERIFIED].
- **Production M4 not yet confirmed.** Bouncer's OAuth path has not been checked with a
  real production token (B8).

## 12. Changes to Paparazzi docs once accepted

- SPEC 9 Auth: replace the `mcp()` plus `jwt()` and `@better-auth/api-key` lines with
  Bouncer (kit, keys page, OAuth provider), and drop `global_fetch_strictly_public` for
  auth.
- SPEC 11 "Auth before M2": token mode stays as the self-host and development path.
- Roadmap M2: replace "API keys (`@better-auth/api-key`, ask first), MCP OAuth" with
  stages P1, P2 and P4, after Bouncer's P0 and P3.
- TODO: remove "approve `@better-auth/api-key`"; add the decisions in section 10.
- DECISIONS: one entry for "Bouncer instead of in-app Better Auth".

## 13. Postscript (2026-12-11): what changed before P1 was built

The plan above was written against Bouncer `main` `6e30ec6`, where nothing was published.
P1 was implemented on 2026-12-11, and three assumptions had moved:

- **B7 is done, differently from 10.5.** `@kiffcollective/bouncer-core` and
  `@kiffcollective/bouncer-kit` 0.1.0 are on npm, so 10.5 A (vendored tarballs) was not
  needed; the published packages are used, pinned exactly (pre-1.0.0, "minor versions
  may break things"). `jose` is their one runtime dependency and is now Paparazzi's too.
- **B1 is superseded by per-product manifests** (Bouncer PR #20, D49 to D53): permissions
  no longer live in `core`'s catalog, so no Bouncer release is needed to add
  Paparazzi's. Each product keeps a `bouncer.permissions.json` in its own repo; this
  repo now has one (the `textures:read` / `textures:convert` of decision 10.4 A), and
  Bouncer `main` already carries the accepted copy as
  `apps/auth-server/permissions/paparazzi.json`.
- **The kit's API matches section 2** (`createKit({ authUrl, issuer, audience })`,
  `authenticate` telling 401/403/503 apart, local JWKS verification for tokens), plus
  outcomes the section 3 table did not list: `rate_limited` (mapped to 503
  `auth_unavailable` with a rate-limit message; Paparazzi has no 429 code) and
  `origin_not_allowed` (the cookie-write CSRF refusal, mapped to 403 `forbidden`).

Implementation notes: the gate is one `requireCaller(permission?)` — Bouncer mode with
both env values set, token mode otherwise (10.8 A kept whole; the plan's `AUTH_MODE`
override was dropped as redundant). Stage P2 was not started.

Security review follow-up, same PR: "token mode otherwise" was tightened to "token
mode when both Bouncer URLs are unset" — with exactly one of the two set the gate
now answers 503 `auth_unavailable` instead of running token mode (section 7's "the
default when `BOUNCER_AUTH_URL` is unset" is superseded), so a half-switched
deployment can never quietly reopen the API to `JWT_SECRET` tokens.
`callerCan` also takes the authenticated mode explicitly now, so a null principal
means grant-all in token mode only; in Bouncer mode it is refused.

## 14. Postscript (2026-12-11): what P2 decided

P2 was built against the section 9 row as written ("protected resource metadata
route(s), `WWW-Authenticate` on 401, `insufficient_scope` on 403, kit on
`/api/mcp`"; the kit itself has been on `/api/mcp` since P1). Three points the plan
left open were decided, and are recorded with the reasoning in `docs/DECISIONS.md`:

- The metadata document is served at the root well-known path only. The
  path-insertion form for `/api/mcp` (section 4's "or the path form") is not served:
  that URL is derived from a resource identifier ending in `/api/mcp`, an audience
  the kit refuses, and a document there claiming the origin audience would fail RFC
  9728 §3.3's identity check. Compliant clients prefer the `WWW-Authenticate` header
  anyway, and probing clients fall back to the root. VERIFY with a real client in P5.
- "403 for missing scope" became a route-level check: `/api/mcp` requires one of the
  two permissions and answers 403 `error="insufficient_scope"` naming both scopes.
  Without it, the route's only 403 was the kit's CSRF refusal, which is not a scope
  refusal. This supersedes P1's "a key with no Paparazzi permission can still
  initialize"; the read-only-key property P1 protected is unchanged, and per-tool
  narrowing still answers as a tool error.
- Token mode has no OAuth face: the metadata route answers 404 and token-mode 401s
  carry no challenge. The half-set Bouncer env answers the gate's 503 on the metadata
  route too, and `BOUNCER_APP_URL` is normalized (trailing slash stripped) so the
  document's `resource`, the kit's audience and the `resource_metadata` URL are
  always one string.

## 15. Stage P5: steps for the Operator

P4 passed locally on 2026-12-10 against Bouncer `main` `18ad279`. These steps assume
decision 10.6 A (`paparazzi.kiff.website`). With another domain, use it everywhere
`paparazzi.kiff.website` appears.

Bouncer first (checkout of `main`, `apps/auth-server`):

1. Set `AUTH_OAUTH_RESOURCES` to its current entries in the `appid=origin` form plus
   Paparazzi, for example
   `demo=https://demo.kiff.website,paparazzi=https://paparazzi.kiff.website`.
2. Set `AUTH_OAUTH_DCR` to `public`.
3. `pnpm run secrets push`, then `pnpm run deploy`. The deploy must be from `18ad279` or
   later (Paparazzi's manifest, open registration, `resource` required).
4. Check that `https://auth.kiff.website/.well-known/oauth-authorization-server` lists a
   `registration_endpoint`.
5. Finish Bouncer's M4 production token check (`docs/guides/m4-token-check.md` there).

Then Paparazzi (this repo, `main`, Docker running):

6. `npx void domain add paparazzi.kiff.website`. Check that `void.config.ts` now lists
   the route (add it under `cloudflare.routes` if not), and commit the config and
   `void.lock.json`.
7. `npx void deploy` (retry once if the image push fails). This applies the two pending
   D1 migrations (`jobs.sandbox_seconds`; `org_id` on `jobs` and `uploads`) and ships the
   code still in token mode.
8. Check `https://paparazzi.kiff.website/api/health`.
9. `npx void secret put BOUNCER_AUTH_URL`, value `https://auth.kiff.website`.
10. `npx void secret put BOUNCER_APP_URL`, value `https://paparazzi.kiff.website`, with no
    trailing slash. Between steps 9 and 10 protected routes answer 503, as designed.
11. `npx void secret delete JWT_SECRET`. Hand-minted tokens stop working.
12. Check that `https://paparazzi.kiff.website/.well-known/oauth-protected-resource`
    names both origins.

Then prove it:

13. On `https://auth.kiff.website/keys`, create a key with `textures:read` and
    `textures:convert`. Your account must belong to an organization.
14. `node scripts/fetch-fixtures.ts`, set `PAPARAZZI_API_KEY` to the key in your shell,
    then `node scripts/smoke-mcp.ts https://paparazzi.kiff.website`.
15. `claude mcp add --transport http paparazzi https://paparazzi.kiff.website/api/mcp`,
    sign in with `/mcp`, and ask it to convert a texture.
16. Revoke the key on the keys page and run step 14's smoke again: it must fail with 401.

If step 14 answers 503 `auth_unavailable`, Paparazzi's Worker cannot reach the auth
server; check that `auth.kiff.website` is a custom domain of the auth Worker, not a
route.
