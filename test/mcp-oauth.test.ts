import { Hono } from "hono";
import { sign } from "hono/jwt";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Principal } from "@kiffcollective/bouncer-core";
import * as metadata from "../routes/.well-known/oauth-protected-resource.ts";
import * as mcp from "../routes/api/mcp.ts";
import { ALL_PERMISSIONS, TEXTURES_READ, TEXTURES_CONVERT } from "../server/edge/permissions.ts";

// The MCP route's OAuth face (docs/research/auth-with-bouncer.md, plan stage P2),
// driven through the real route files mounted on Hono, the way test/auth-routes.test.ts
// drives the gate: the RFC 9728 metadata document, the WWW-Authenticate challenges, and
// every refusal they do or do not belong on.
//
// Bouncer mode is faked exactly as test/auth.test.ts fakes it: the real published kit
// verifies jose-signed access tokens against a fake JWKS, and a `bnc_` key is answered
// by a fake /api/principal. Every case uses a fresh audience, so every case builds a
// fresh kit and JWKS cache. Storage bindings throw if touched: the refusals must happen
// before any access, and the tools driven here are the ones that need neither the
// database nor storage (initialize, list_formats, and create_upload's permission
// refusal, which fires before the upload service runs).

const AUTH = "https://auth.example.com";
const TOKEN_SECRET = "0123456789abcdef0123456789abcdef0123456789";
const PROTOCOL_VERSION = "2025-06-18";
const METADATA_PATH = "/.well-known/oauth-protected-resource";

// --- The environment the routes see ---------------------------------------------------

const envValues = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }));

vi.mock("void/env", () => ({
  env: new Proxy({}, { get: (_target, key: string) => envValues.current[key] }),
}));
vi.mock("cloudflare:workers", () => ({ env: new Proxy({}, { get: () => undefined }) }));

/** Bouncer mode: both env values set, a fresh app origin every call (fresh kit). */
function bouncerEnv(): string {
  const audience = `https://app-${Math.random().toString(36).slice(2, 10)}.example.com`;
  envValues.current = { BOUNCER_AUTH_URL: AUTH, BOUNCER_APP_URL: audience };
  return audience;
}

/** Token mode: the built-in gate's environment. */
function tokenEnv(): void {
  envValues.current = { JWT_SECRET: TOKEN_SECRET };
}

beforeEach(() => {
  envValues.current = {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// --- The fake auth server -------------------------------------------------------------

const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "EdDSA", use: "sig" };

/** A principal as the auth server would describe it. */
function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: "user-1",
    name: "Ada",
    kind: "user",
    credentialKind: "apiKey",
    credentialId: "key-1",
    ownerUserId: "user-1",
    orgId: "org-1",
    roles: ["member"],
    permissions: [TEXTURES_READ, TEXTURES_CONVERT],
    ...overrides,
  };
}

type FetchHandler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

/** Replaces global fetch, which the kit binds when it is created. */
function stubAuth(handler: FetchHandler): void {
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(handler(asUrl(input), init)),
  );
}

function asUrl(input: string | URL | Request): URL {
  return input instanceof Request ? new URL(input.url) : new URL(input);
}

/** Serves the fake JWKS, plus whichever principal the arriving key names. */
function serveAuth(who: Principal | null): FetchHandler {
  return (url) => {
    if (url.pathname === "/api/auth/jwks") return Response.json({ keys: [jwk] });
    if (url.pathname === "/api/principal") {
      if (who === null) return new Response(null, { status: 401 });
      return Response.json({ principal: who });
    }
    return new Response(null, { status: 404 });
  };
}

/** An OAuth access token signed with the test key, as Bouncer's own kit tests do. */
async function accessToken(
  claims: JWTPayload,
  audience: string,
  options: { aud?: string } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" })
    .setIssuer(AUTH)
    .setAudience(options.aud ?? audience)
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(privateKey);
}

/** The claims of a person's access token; the kit intersects scope with entitlements. */
function userClaims(scope: string, entitlements: string[]): JWTPayload {
  return {
    sub: "user-7",
    client_id: "client-1",
    scope,
    roles: ["member"],
    entitlements,
    org_id: "org-7",
  };
}

/** An HS256 token as scripts/mint-token.ts mints them. */
async function mintedToken(sub: string, days = 30): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return sign({ sub, iat: now, exp: now + Math.round(days * 86400) }, TOKEN_SECRET, "HS256");
}

// --- The mounted routes ---------------------------------------------------------------

/** Storage bindings that fail the test the moment anything touches them. */
const throwingBucket = {
  put: () => {
    throw new Error("a refused request must not touch storage");
  },
  get: () => {
    throw new Error("a refused request must not touch storage");
  },
  createMultipartUpload: () => {
    throw new Error("a refused request must not touch storage");
  },
};

type Handler = (c: unknown) => Promise<Response>;

function mount(): Hono {
  const app = new Hono();
  const add = (method: string, path: string, handler: Handler) =>
    app.on(method, [path], handler as never);
  add("POST", "/api/mcp", mcp.POST as unknown as Handler);
  add("GET", "/api/mcp", mcp.GET as unknown as Handler);
  add("GET", METADATA_PATH, metadata.GET as unknown as Handler);
  return app;
}

/** One request to the mounted app, with the throwing storage bindings. */
function call(
  app: Hono,
  method: string,
  path: string,
  authorization?: string,
  body?: string,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return Promise.resolve(
    app.request(
      path,
      {
        method,
        headers: {
          ...(authorization === undefined ? {} : { authorization }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...extraHeaders,
        },
        ...(body === undefined ? {} : { body }),
      },
      { UPLOADS: throwingBucket, OUTPUTS: throwingBucket } as never,
    ),
  );
}

/** One JSON-RPC request to /api/mcp, reading the challenge header beside the answer. */
async function rpc(
  app: Hono,
  authorization: string | undefined,
  method: string,
  params: unknown,
): Promise<{ status: number; message: Record<string, unknown> | null; challenge: string | null }> {
  const response = await call(
    app,
    "POST",
    "/api/mcp",
    authorization,
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    // The same headers scripts/smoke-mcp.ts sends: JSON or the first SSE event, and
    // the protocol version the SDK expects on stateless requests.
    {
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
    },
  );
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5)
    : text;
  return {
    status: response.status,
    message: json ? (JSON.parse(json) as Record<string, unknown>) : null,
    challenge: response.headers.get("www-authenticate"),
  };
}

/** The initialize request every MCP session starts with. */
const INITIALIZE = {
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: "test", version: "0" },
};

/** The metadata document's URL for one audience, as the challenges must name it. */
function metadataUrl(audience: string): string {
  return `${audience}${METADATA_PATH}`;
}

// --- The metadata route --------------------------------------------------------------

describe("the protected resource metadata route", () => {
  it("serves the RFC 9728 document in Bouncer mode, without calling the auth server", async () => {
    const audience = bouncerEnv();
    // The document is built from the env alone; a kit call here would also mean a
    // network round trip on a public discovery route.
    stubAuth(() => {
      throw new Error("the metadata route must not call the auth server");
    });

    const response = await call(mount(), "GET", METADATA_PATH);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      // The resource is the audience itself, so clients request tokens the kit accepts.
      resource: audience,
      // The auth server's issuer identifier is its origin, as the kit verifies iss.
      authorization_servers: ["https://auth.example.com"],
      scopes_supported: [TEXTURES_READ, TEXTURES_CONVERT],
      bearer_methods_supported: ["header"],
      resource_name: "Paparazzi",
    });
  });

  it("answers 404 in token mode: there is no OAuth to describe", async () => {
    const app = mount();

    // With a JWT secret set (self-hosting) and with nothing set at all.
    tokenEnv();
    const withSecret = await call(app, "GET", METADATA_PATH);
    expect(withSecret.status).toBe(404);
    expect(((await withSecret.json()) as { error: { code: string } }).error.code).toBe("not_found");

    envValues.current = {};
    const bare = await call(app, "GET", METADATA_PATH);
    expect(bare.status).toBe(404);
  });

  it("answers 503 auth_unavailable while the Bouncer env is half-set, both halves", async () => {
    const app = mount();

    envValues.current = { BOUNCER_AUTH_URL: AUTH };
    const withoutApp = await call(app, "GET", METADATA_PATH);
    const withoutAppBody = (await withoutApp.json()) as {
      error: { code: string; message: string };
    };
    expect(withoutApp.status).toBe(503);
    expect(withoutAppBody.error.code).toBe("auth_unavailable");
    expect(withoutAppBody.error.message).toContain("BOUNCER_APP_URL is not set");

    envValues.current = { BOUNCER_APP_URL: "https://app.example.com" };
    const withoutAuth = await call(app, "GET", METADATA_PATH);
    expect(withoutAuth.status).toBe(503);
  });
});

describe("the metadata route and BOUNCER_APP_URL", () => {
  it.each([
    "https://app.example.com/path",
    "https://app.example.com?secret=abc",
    "https://app.example.com#secret",
  ])("answers 503 without echoing %s", async (appUrl) => {
    envValues.current = { BOUNCER_AUTH_URL: AUTH, BOUNCER_APP_URL: appUrl };

    const refused = await call(mount(), "GET", METADATA_PATH);
    expect(refused.status).toBe(503);
    const { error } = (await refused.json()) as { error: { code: string; message: string } };
    expect(error.code).toBe("auth_unavailable");
    expect(error.message).toContain("BOUNCER_APP_URL");
    expect(error.message).not.toContain(appUrl);
  });

  it.each(["https://app.example.com", "https://app.example.com/"])(
    "names the origin as the resource for %s",
    async (appUrl) => {
      envValues.current = { BOUNCER_AUTH_URL: AUTH, BOUNCER_APP_URL: appUrl };

      const served = await call(mount(), "GET", METADATA_PATH);
      expect(served.status).toBe(200);
      expect(await served.json()).toMatchObject({ resource: "https://app.example.com" });
    },
  );
});

// --- The MCP route's challenges ------------------------------------------------------

describe("the MCP route's Bearer challenges (Bouncer mode)", () => {
  it("401 without a credential points at the metadata and names the scopes", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));

    const refused = await rpc(mount(), undefined, "initialize", INITIALIZE);
    expect(refused.status).toBe(401);
    // No credential arrived, so RFC 6750 leaves the challenge without an error code.
    expect(refused.challenge).toBe(
      `Bearer resource_metadata="${metadataUrl(audience)}", scope="${ALL_PERMISSIONS.join(" ")}"`,
    );
  });

  it("401 for a token minted for another audience (demo-app) names invalid_token", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));
    const demo = await accessToken(
      userClaims(`openid ${TEXTURES_READ} ${TEXTURES_CONVERT}`, [TEXTURES_READ, TEXTURES_CONVERT]),
      audience,
      { aud: "https://demo.example.com" },
    );

    const refused = await rpc(mount(), `Bearer ${demo}`, "initialize", INITIALIZE);
    expect(refused.status).toBe(401);
    expect(((refused.message as { error?: { code?: string } }).error ?? {}).code).toBe(
      "unauthorized",
    );
    expect(refused.challenge).toBe(
      `Bearer error="invalid_token", resource_metadata="${metadataUrl(audience)}", scope="${ALL_PERMISSIONS.join(" ")}"`,
    );
  });

  it("401 for a revoked key names invalid_token too", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(null));

    const refused = await rpc(mount(), "Bearer bnc_revoked", "initialize", INITIALIZE);
    expect(refused.status).toBe(401);
    expect(refused.challenge).toContain('error="invalid_token"');
    expect(refused.challenge).toContain(`resource_metadata="${metadataUrl(audience)}"`);
  });

  it("accepts a token for this app's audience: initialize and list_formats work", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));
    const bearer = `Bearer ${await accessToken(
      userClaims(`openid ${TEXTURES_READ} ${TEXTURES_CONVERT}`, [TEXTURES_READ, TEXTURES_CONVERT]),
      audience,
    )}`;

    const app = mount();
    const initialized = await rpc(app, bearer, "initialize", INITIALIZE);
    expect(initialized.status).toBe(200);
    expect((initialized.message as { result?: { serverInfo?: unknown } }).result).toBeDefined();

    const formats = await rpc(app, bearer, "tools/call", {
      name: "list_formats",
      arguments: {},
    });
    expect(formats.status).toBe(200);
    expect((formats.message as { result?: { isError?: boolean } }).result?.isError).toBeUndefined();
  });

  it("narrows inside: a read-only token keeps the read tools and is refused per tool", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));
    const readOnly = `Bearer ${await accessToken(
      userClaims(`openid ${TEXTURES_READ}`, [TEXTURES_READ]),
      audience,
    )}`;

    const app = mount();
    const initialized = await rpc(app, readOnly, "initialize", INITIALIZE);
    expect(initialized.status).toBe(200);

    const formats = await rpc(app, readOnly, "tools/call", { name: "list_formats", arguments: {} });
    expect((formats.message as { result?: { isError?: boolean } }).result?.isError).toBeUndefined();

    // create_upload needs textures:convert; the refusal is the tool error carrying the
    // HTTP error JSON, as before P2 (the storage binding would fail the test if run).
    const convert = await rpc(app, readOnly, "tools/call", {
      name: "create_upload",
      arguments: { fileName: "brick.png", size: 1024 },
    });
    const content =
      (convert.message as { result?: { content?: Array<{ text: string }> } }).result?.content ?? [];
    const error = JSON.parse(content[0]?.text ?? "{}") as { error: { code: string } };
    expect(error.error.code).toBe("forbidden");
  });

  it("403 insufficient_scope for a token holding no Paparazzi permission", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));
    const noPermissions = `Bearer ${await accessToken(
      userClaims("openid billing:read", ["billing:read"]),
      audience,
    )}`;

    const refused = await rpc(mount(), noPermissions, "initialize", INITIALIZE);
    expect(refused.status).toBe(403);
    expect(((refused.message as { error?: { code?: string } }).error ?? {}).code).toBe("forbidden");
    expect(refused.challenge).toBe(
      `Bearer error="insufficient_scope", scope="${ALL_PERMISSIONS.join(" ")}", resource_metadata="${metadataUrl(audience)}"`,
    );
  });

  it("the same 403 insufficient_scope for a key whose principal holds none", async () => {
    const audience = bouncerEnv();
    const noTextures = principal({ id: "mallory", permissions: ["billing:read"] });
    stubAuth(serveAuth(noTextures));

    const refused = await rpc(mount(), "Bearer bnc_mallory-key", "initialize", INITIALIZE);
    expect(refused.status).toBe(403);
    expect(refused.challenge).toContain('error="insufficient_scope"');
    expect(refused.challenge).toContain(`resource_metadata="${metadataUrl(audience)}"`);
  });

  it("503 auth_unavailable when the auth server is unreachable, with no challenge", async () => {
    bouncerEnv();
    stubAuth(() => {
      throw new Error("network is down");
    });

    const down = await rpc(mount(), "Bearer bnc_any", "initialize", INITIALIZE);
    expect(down.status).toBe(503);
    expect(((down.message as { error?: { code?: string } }).error ?? {}).code).toBe(
      "auth_unavailable",
    );
    expect(down.challenge).toBeNull();
  });

  it("503 on a half-set Bouncer env, even for a minted token: never token mode", async () => {
    envValues.current = { BOUNCER_APP_URL: "https://app.example.com", JWT_SECRET: TOKEN_SECRET };

    const withToken = await rpc(
      mount(),
      `Bearer ${await mintedToken("alice")}`,
      "initialize",
      INITIALIZE,
    );
    expect(withToken.status).toBe(503);
    expect(((withToken.message as { error?: { code?: string } }).error ?? {}).code).toBe(
      "auth_unavailable",
    );
    expect(withToken.challenge).toBeNull();
  });

  it("the CSRF 403 (a cookie-authenticated write from a foreign origin) claims no scope", async () => {
    bouncerEnv();
    stubAuth(serveAuth({ ...principal(), credentialKind: "session" }));

    // The kit's CSRF refusal: a session cookie on a write from another origin.
    const response = await call(
      mount(),
      "POST",
      "/api/mcp",
      undefined,
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: INITIALIZE }),
      {
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        cookie: "__Secure-better-auth.session_token=abc.def",
        origin: "https://evil.example.com",
      },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it("an unauthenticated GET gets the same 401 challenge (SSE stream opens are GETs)", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));

    const response = await call(mount(), "GET", "/api/mcp");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${metadataUrl(audience)}", scope="${ALL_PERMISSIONS.join(" ")}"`,
    );
  });
});

// --- Token mode ----------------------------------------------------------------------

describe("token mode (self-hosting) keeps its plain answers", () => {
  it("401 without a challenge, and a minted token still works end to end", async () => {
    tokenEnv();

    const app = mount();
    const refused = await rpc(app, undefined, "initialize", INITIALIZE);
    expect(refused.status).toBe(401);
    // No OAuth to advertise in token mode: the challenge is absent, not empty.
    expect(refused.challenge).toBeNull();

    const bearer = `Bearer ${await mintedToken("alice")}`;
    const initialized = await rpc(app, bearer, "initialize", INITIALIZE);
    expect(initialized.status).toBe(200);

    // Token mode grants every permission; the read tools work without a principal.
    const formats = await rpc(app, bearer, "tools/call", { name: "list_formats", arguments: {} });
    expect((formats.message as { result?: { isError?: boolean } }).result?.isError).toBeUndefined();
  });
});
