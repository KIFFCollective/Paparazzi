// Walks the whole sign-in of an unknown MCP client against a local Bouncer and a local
// Paparazzi in Bouncer mode (docs/research/auth-with-bouncer.md section 4, stage P4):
// discovery, dynamic client registration, authorization with `resource` (also in the
// `https://host/` form the MCP TypeScript SDK sends), consent, token, MCP calls, the
// refusals, and an API key that stops working once revoked. No conversion runs, so
// Docker is only needed to start the dev server. Manual script, never in CI.
//
//   SETUP_TOKEN=... node scripts/smoke-mcp-oauth.ts [paparazzi-url]
//
// Paparazzi's .env:
//   BOUNCER_AUTH_URL=http://localhost:5180
//   BOUNCER_APP_URL=http://localhost:5173
// Bouncer's apps/auth-server/.env (throwaway local values):
//   AUTH_BOOTSTRAP_EMAIL=owner@example.com
//   AUTH_SETUP_TOKEN=<random, at least 32 characters>
//   AUTH_OAUTH_RESOURCES=paparazzi=http://localhost:5173,demo=http://localhost:5181
//   AUTH_OAUTH_DCR=public
// The second audience only serves to get a token meant for another app. Open
// registration allows 5 attempts a minute, so wait a minute between runs.
//
// Settings besides those in scripts/local-bouncer.ts:
//   OTHER_AUDIENCE  default http://localhost:5181
// No token, key or code is ever printed.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type UploadView, createClient } from "./api-client.ts";
import {
  Browser,
  bootstrapEmail,
  bootstrapPassword,
  bouncerUrl,
  createKey,
  localUrl,
  organizationId,
  revokeKey,
  signIn,
} from "./local-bouncer.ts";
import { createMcpClient, postMcp } from "./mcp-client.ts";

const appUrl = localUrl(process.argv[2] ?? "http://localhost:5173");
const otherAudience = process.env.OTHER_AUDIENCE ?? "http://localhost:5181";
// A native client's loopback redirect. Nothing listens: the code is read from the
// redirect's Location.
const redirectUri = "http://127.0.0.1:59999/callback";
const FULL_SCOPE = "textures:read textures:convert offline_access";

let failures = 0;

function check(ok: boolean, label: string, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok || detail === "" ? "" : `: ${detail}`}`);
  if (!ok) failures++;
}

/** A check everything after it depends on. */
function require(ok: boolean, label: string, detail = ""): asserts ok {
  check(ok, label, detail);
  if (!ok) throw new Error(`cannot continue after: ${label}`);
}

// --- The OAuth client -----------------------------------------------------------------

type ServerMetadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  code_challenge_methods_supported: string[];
};

type Tokens = { access_token?: string; refresh_token?: string; error?: string };

/** The signed-in or signed-out person, and the client they are authorizing. */
type Session = { browser: Browser; server: ServerMetadata; clientId: string };

/**
 * Sends the browser to the authorization endpoint and walks whatever the person would
 * see (sign-in, organization choice, consent) until the redirect back to the client.
 */
async function authorize(
  session: Session,
  resource: string | null,
  scope: string,
): Promise<{ redirect: URL; verifier: string; state: string; pages: string[] }> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(8).toString("hex");
  const url = new URL(session.server.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: session.clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...(resource === null ? {} : { resource }),
  }).toString();

  const { browser } = session;
  const pages: string[] = [];
  let at = await browser.follow(await browser.request("GET", url.pathname + url.search));
  for (let step = 0; step < 6 && at !== null; step++) {
    if (at.origin !== bouncerUrl) return { redirect: at, verifier, state, pages };
    pages.push(at.pathname);
    const oauthQuery = at.search.slice(1);
    let response: Response;
    if (at.pathname === "/login") {
      response = await browser.request("POST", "/login?authorize", {
        form: { email: bootstrapEmail, password: bootstrapPassword, oauthQuery },
      });
    } else if (at.pathname === "/choose-organization") {
      response = await browser.request("POST", "/choose-organization?choose", {
        form: { oauthQuery, organizationId: await organizationId(browser) },
      });
    } else if (at.pathname === "/consent") {
      const page = await browser.request("GET", at.pathname + at.search);
      // The consent page sends a person in several organizations to choose one first.
      response =
        page.status === 200
          ? await browser.request("POST", "/consent?answer", {
              form: { oauthQuery, decision: "accept" },
            })
          : page;
    } else {
      break;
    }
    at = await browser.follow(response);
  }
  throw new Error(`the authorization stopped at ${at?.pathname ?? "no redirect"}`);
}

async function tokenRequest(server: ServerMetadata, form: Record<string, string>): Promise<Tokens> {
  const response = await fetch(server.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  });
  return (await response.json()) as Tokens;
}

/** Authorizes and exchanges the code, sending the same `resource` both times. */
async function obtainTokens(session: Session, resource: string, scope: string) {
  const grant = await authorize(session, resource, scope);
  const tokens = await tokenRequest(session.server, {
    grant_type: "authorization_code",
    code: grant.redirect.searchParams.get("code") ?? "",
    client_id: session.clientId,
    redirect_uri: redirectUri,
    code_verifier: grant.verifier,
    resource,
  });
  return { grant, tokens };
}

/** The `aud` of a JWT, read without verifying: Paparazzi's answer does that. */
function audienceOf(token: string): string[] {
  const claims = JSON.parse(
    Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
  ) as { aud?: string | string[] };
  return [claims.aud ?? []].flat();
}

function registerClient(server: ServerMetadata, extra: Record<string, unknown>) {
  return fetch(server.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: `paparazzi-smoke-${Date.now().toString(36)}`,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      application_type: "native",
      ...extra,
    }),
  });
}

// --- Calls to Paparazzi ---------------------------------------------------------------

/** What `GET /api/jobs/<unknown>` says: 404 means the credential got through. */
async function httpStatus(authorization: string): Promise<number> {
  const response = await fetch(`${appUrl}/api/jobs/00000000-0000-7000-8000-000000000000`, {
    headers: { authorization },
  });
  return response.status;
}

/** Both interfaces refuse this credential as unauthorized. */
async function checkRefused(token: string, label: string): Promise<void> {
  const mcp = await postMcp(appUrl, `Bearer ${token}`, "tools/list", {});
  const http = await httpStatus(`Bearer ${token}`);
  check(
    mcp.status === 401 &&
      http === 401 &&
      (mcp.headers.get("www-authenticate") ?? "").includes('error="invalid_token"'),
    label,
    `MCP ${mcp.status}, HTTP ${http}`,
  );
}

/** One MCP session and one upload over HTTP with the same credential, as an agent would. */
async function checkAccepted(token: string, label: string): Promise<void> {
  const authorization = `Bearer ${token}`;
  const mcp = createMcpClient(appUrl, authorization);
  await mcp.initialize("smoke-mcp-oauth");
  const formats = await mcp.callTool<{ formats?: unknown[] }>("list_formats", {});
  check(!formats.isError && (formats.value.formats?.length ?? 0) > 0, `${label}: list_formats`);

  const bytes = readFileSync(resolve("test/fixtures", "brick_512.png"));
  const created = await mcp.callTool<UploadView>("create_upload", {
    fileName: "brick_512.png",
    size: bytes.length,
  });
  require(!created.isError, `${label}: create_upload`, created.text);
  const http = createClient(appUrl, token);
  await http.putParts(
    { ...created.value, partUrlTemplate: created.value.partUrlTemplate.replace(appUrl, "") },
    bytes,
  );
  const completed = await mcp.callTool<UploadView>("complete_upload", {
    uploadId: created.value.id,
  });
  check(
    !completed.isError && completed.value.kind !== undefined,
    `${label}: parts PUT over HTTP with the same credential, then complete_upload`,
    completed.text,
  );
}

// --- The flow ---------------------------------------------------------------------------

async function main(): Promise<void> {
  // 1. Discovery, starting from nothing but the MCP endpoint's address.
  const bare = await postMcp(appUrl, null, "tools/list", {});
  const challenge = bare.headers.get("www-authenticate") ?? "";
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  require(bare.status === 401 &&
    metadataUrl !== undefined &&
    !challenge.includes(
      "error=",
    ), "an MCP call without a credential is 401 with a pointer to the metadata", `${bare.status} ${challenge}`);
  const resource = (await (await fetch(metadataUrl)).json()) as {
    resource: string;
    authorization_servers: string[];
    scopes_supported: string[];
  };
  require(resource.resource === appUrl &&
    resource.authorization_servers[0] ===
      bouncerUrl, "the protected resource metadata names this app and the local Bouncer", JSON.stringify(
    resource,
  ));
  const server = (await (
    await fetch(`${bouncerUrl}/.well-known/oauth-authorization-server`)
  ).json()) as ServerMetadata;
  require(server.registration_endpoint !== undefined &&
    server.code_challenge_methods_supported.includes(
      "S256",
    ), "the auth server advertises registration and PKCE (needs AUTH_OAUTH_DCR=public)", JSON.stringify(
    server,
  ));

  // The bootstrap account must exist before a signed-out person can log in with it.
  const admin = await signIn();
  await organizationId(admin);

  // 2. The client registers itself, as a public native client.
  const confidential = await registerClient(server, {
    token_endpoint_auth_method: "client_secret_basic",
  });
  check(confidential.status === 400, "a confidential registration is refused");
  const registration = await registerClient(server, { token_endpoint_auth_method: "none" });
  const client = (await registration.json()) as { client_id?: string; client_secret?: string };
  require(registration.status === 201 &&
    client.client_id !== undefined &&
    client.client_secret ===
      undefined, "a public client registers itself and gets no secret", `${registration.status} (429 means: wait a minute)`);
  const session: Session = { browser: new Browser(), server, clientId: client.client_id };

  // 3. A signed-out person signs in, consents, and the code becomes tokens.
  const first = await obtainTokens(session, resource.resource, FULL_SCOPE);
  require(first.grant.pages.includes("/login") &&
    first.grant.pages.includes("/consent") &&
    first.grant.redirect.searchParams.get("state") ===
      first.grant
        .state, "authorization goes through sign-in and consent back to the loopback client", first.grant.pages.join(
    " ",
  ));
  const accessToken = first.tokens.access_token ?? "";
  require(audienceOf(accessToken).includes(appUrl) &&
    first.tokens.refresh_token !==
      undefined, "the client gets a JWT for this app and a refresh token", first.tokens.error ??
    "");
  await checkAccepted(accessToken, "OAuth token");

  // 4. The trailing-slash form of the resource names the same audience.
  const slashed = await obtainTokens(session, `${appUrl}/`, FULL_SCOPE);
  const slashedToken = slashed.tokens.access_token ?? "";
  const audience = slashedToken === "" ? [] : audienceOf(slashedToken);
  check(
    audience.includes(appUrl) && !audience.includes(`${appUrl}/`),
    "`resource` with a trailing slash gives a token for the configured audience",
    slashed.tokens.error ?? JSON.stringify(audience),
  );
  check(
    (await httpStatus(`Bearer ${slashedToken}`)) === 404,
    "Paparazzi accepts the token asked for with a trailing slash",
  );

  const refreshed = await tokenRequest(server, {
    grant_type: "refresh_token",
    refresh_token: first.tokens.refresh_token ?? "",
    client_id: session.clientId,
    resource: `${appUrl}/`,
  });
  check(
    refreshed.access_token !== undefined &&
      (await httpStatus(`Bearer ${refreshed.access_token}`)) === 404,
    "the refresh token buys a new access token that works",
    refreshed.error ?? "",
  );

  // 5. Refusals at the auth server.
  for (const [label, asked] of [
    ["a request naming no resource", null],
    ["a resource that is no configured audience", `${appUrl}/api/mcp`],
  ] as const) {
    const refused = await authorize(session, asked, FULL_SCOPE);
    check(
      refused.redirect.searchParams.get("error") === "invalid_target" &&
        !refused.redirect.searchParams.has("code"),
      `${label} is refused with invalid_target`,
      refused.redirect.searchParams.get("error") ?? "got a code",
    );
  }
  const stolen = await authorize(session, appUrl, FULL_SCOPE);
  const wrongVerifier = await tokenRequest(server, {
    grant_type: "authorization_code",
    code: stolen.redirect.searchParams.get("code") ?? "",
    client_id: session.clientId,
    redirect_uri: redirectUri,
    code_verifier: randomBytes(32).toString("base64url"),
    resource: appUrl,
  });
  check(wrongVerifier.access_token === undefined, "a code with the wrong PKCE verifier is refused");

  // 6. Refusals at Paparazzi.
  await checkRefused("not-a-token", "a made-up token is refused");
  const foreign = await obtainTokens(session, otherAudience, "openid");
  require(foreign.tokens.access_token !==
    undefined, "a token for another app's audience can be had", foreign.tokens.error ?? "");
  await checkRefused(foreign.tokens.access_token, "a token for another audience is refused");

  const readOnly = (await obtainTokens(session, appUrl, "textures:read")).tokens.access_token;
  require(readOnly !== undefined, "a read-only token can be had");
  const reader = createMcpClient(appUrl, `Bearer ${readOnly}`);
  const readTool = await reader.callTool("list_formats", {});
  const writeTool = await reader.callTool<{ error?: { code: string } }>("create_upload", {
    fileName: "a.png",
    size: 100,
  });
  const write = await fetch(`${appUrl}/api/uploads`, {
    method: "POST",
    headers: { authorization: `Bearer ${readOnly}`, "content-type": "application/json" },
    body: JSON.stringify({ fileName: "a.png", size: 100 }),
  });
  check(
    !readTool.isError && writeTool.value.error?.code === "forbidden" && write.status === 403,
    "a read-only token reads but cannot upload, over MCP or HTTP",
    `${writeTool.text} HTTP ${write.status}`,
  );

  const noScope = (await obtainTokens(session, appUrl, "openid")).tokens.access_token ?? "";
  const unscoped = await postMcp(appUrl, `Bearer ${noScope}`, "tools/list", {});
  check(
    unscoped.status === 403 &&
      (unscoped.headers.get("www-authenticate") ?? "").includes('error="insufficient_scope"'),
    "a token with no Paparazzi scope gets 403 insufficient_scope",
    `${unscoped.status}`,
  );

  // 7. An API key works as a header, and stops working once revoked.
  const key = await createKey(admin, resource.scopes_supported);
  await checkAccepted(key.key, "API key");
  await revokeKey(admin, key.id);
  await checkRefused(key.key, "a revoked key is refused");
}

try {
  await main();
} catch (error) {
  failures++;
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
}
console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
