import type { Permission, Principal } from "@kiffcollective/bouncer-core";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { sign } from "hono/jwt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { callerCan, requireCaller } from "../server/edge/auth.ts";
import type { Caller } from "../server/services/data/ownership.ts";
import { TEXTURES_READ, TEXTURES_CONVERT } from "../server/edge/permissions.ts";

// The one API gate (server/edge/auth.ts), tested in both of its modes
// (docs/research/auth-with-bouncer.md, plan stage P1).
//
// Bouncer mode is tested with the real published kit and a mocked `fetch`, exactly as
// Bouncer's own kit tests do: a `bnc_` key is answered by a fake /api/principal, and
// OAuth access tokens are signed with a local jose key whose public half is served
// from a fake JWKS. Every case uses a fresh audience, so every case gets a fresh kit
// and a fresh JWKS cache inside it; env values are per-case through the void/env mock.
//
// The second thing these tests pin is fail-closed: whenever the auth server cannot
// answer, or the Bouncer env is only half-switched, the gate refuses (503
// auth_unavailable) and the handler must never run. Bouncer mode must also survive a
// forged credential: a token from the wrong issuer, and the classic algorithm
// confusion (an HS256 token whose "secret" is the auth server's published public key),
// are both refused below.

const AUTH = "https://auth.example.com";
const TOKEN_SECRET = "0123456789abcdef0123456789abcdef0123456789";
const KEY = "bnc_abcdefghijklmnop";

// --- The environment the gate reads -------------------------------------------------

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

/** Token mode: the M1 gate's environment. */
function tokenEnv(): void {
  envValues.current = { JWT_SECRET: TOKEN_SECRET };
}

beforeEach(() => {
  envValues.current = {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// --- The fake auth server -----------------------------------------------------------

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

/**
 * The URL a fetch was called with. The kit and jose pass strings and URLs; Request is
 * accepted only so the stub matches the global fetch signature.
 */
function asUrl(input: string | URL | Request): URL {
  return input instanceof Request ? new URL(input.url) : new URL(input);
}

/** Replaces global fetch, which the kit binds when it is created. */
function stubAuth(handler: FetchHandler): void {
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(handler(asUrl(input), init)),
  );
}

/** Serves the fake JWKS plus one principal for every credential check. */
function serveAuth(who: Principal | null, jwksDown = false): FetchHandler {
  return (url) => {
    if (url.pathname === "/api/auth/jwks") {
      return jwksDown ? new Response("down", { status: 503 }) : Response.json({ keys: [jwk] });
    }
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
  options: { aud?: string; exp?: string; iss?: string } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" })
    .setIssuer(options.iss ?? AUTH)
    .setAudience(options.aud ?? audience)
    .setIssuedAt()
    .setExpirationTime(options.exp ?? "15m")
    .sign(privateKey);
}

/** An HS256 token as scripts/mint-token.ts mints them. */
async function mintedToken(sub: string, days = 30): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return sign({ sub, iat: now, exp: now + Math.round(days * 86400) }, TOKEN_SECRET, "HS256");
}

// --- Driving the gate ---------------------------------------------------------------

type GateResult = {
  /** The refusal response, or null when the handler ran. */
  refusal: Response | null;
  /** Whether the handler behind the gate ran. False on every refusal. */
  ran: boolean;
  caller?: string;
  orgId?: string | null;
  principal?: Principal | null;
};

async function gate(permission: Permission | undefined, request: Request): Promise<GateResult> {
  let ran = false;
  const values = new Map<string, unknown>();
  const context = {
    req: {
      raw: request,
      header: (name: string) => request.headers.get(name) ?? undefined,
    },
    set: (key: string, value: unknown) => void values.set(key, value),
    get: (key: string) => values.get(key),
  };
  const middleware = requireCaller(permission) as (
    c: typeof context,
    next: () => Promise<void>,
  ) => Promise<Response | undefined>;
  const refusal = await middleware(context, async () => {
    ran = true;
  });
  if (refusal !== undefined) return { refusal, ran };
  if (!ran) throw new Error("the gate neither refused nor ran the handler");
  return {
    refusal: null,
    ran,
    caller: (values.get("caller") as Caller | undefined)?.id,
    orgId: (values.get("caller") as Caller | undefined)?.orgId,
    principal: values.get("principal") as Principal | null,
  };
}

/** The refusal response parsed as our error body. */
async function errorBody(response: Response): Promise<{ code: string; message: string }> {
  const body = (await response.json()) as { error: { code: string; message: string } };
  return body.error;
}

function bearer(value: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${value}`);
  return new Request("https://paparazzi.example.com/api/jobs", { ...init, headers });
}

// --- Bouncer mode: API keys ---------------------------------------------------------

describe("Bouncer mode: API keys (mocked fetch)", () => {
  it("accepts a key: the principal's id is the owner, its orgId is stored", async () => {
    bouncerEnv();
    const calls: Array<{ url: string; authorization?: string }> = [];
    stubAuth((url, init) => {
      calls.push({
        url: url.href,
        authorization: (init?.headers as Record<string, string>)?.authorization,
      });
      return serveAuth(principal())(url, init);
    });

    const result = await gate(TEXTURES_CONVERT, bearer(KEY));
    expect(result.refusal).toBeNull();
    expect(result.ran).toBe(true);
    expect(result.caller).toBe("user-1");
    expect(result.orgId).toBe("org-1");
    expect(result.principal?.id).toBe("user-1");

    // The key went to the auth server, as the Bearer that arrived.
    expect(calls).toEqual([
      {
        url: `${AUTH}/api/principal`,
        authorization: `Bearer ${KEY}`,
      },
    ]);
  });

  it("refuses a revoked key with 401 unauthorized", async () => {
    bouncerEnv();
    stubAuth(serveAuth(null));

    const result = await gate(TEXTURES_CONVERT, bearer(KEY));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(401);
    expect((await errorBody(result.refusal!)).code).toBe("unauthorized");
  });

  it("refuses a key without the route's permission with 403 forbidden", async () => {
    bouncerEnv();
    const readOnly = principal({ permissions: ["textures:read"] });
    stubAuth(serveAuth(readOnly));

    const refused = await gate(TEXTURES_CONVERT, bearer(KEY));
    expect(refused.ran).toBe(false);
    expect(refused.refusal?.status).toBe(403);
    expect((await errorBody(refused.refusal!)).code).toBe("forbidden");

    // The same key reaches the read routes: the check is per permission, not per key.
    const read = await gate(TEXTURES_READ, bearer(KEY));
    expect(read.ran).toBe(true);
    expect(read.caller).toBe("user-1");
  });

  it("refuses a key whose principal holds no Paparazzi permission at all", async () => {
    bouncerEnv();
    stubAuth(serveAuth(principal({ permissions: ["billing:read"] })));

    const result = await gate(TEXTURES_READ, bearer(KEY));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(403);
  });

  it("answers 503 auth_unavailable, never access, when the auth server is unreachable", async () => {
    bouncerEnv();
    stubAuth(() => {
      throw new Error("network is down");
    });

    const result = await gate(TEXTURES_READ, bearer(KEY));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(503);
    expect((await errorBody(result.refusal!)).code).toBe("auth_unavailable");
  });

  it("answers 503 auth_unavailable when the auth server errors or answers garbage", async () => {
    for (const broken of [
      () => new Response("oops", { status: 500 }),
      () => new Response("<html>not json</html>", { status: 200 }),
    ]) {
      bouncerEnv();
      stubAuth((url) =>
        url.pathname === "/api/principal" ? broken() : serveAuth(principal())(url),
      );
      const result = await gate(TEXTURES_READ, bearer(KEY));
      expect(result.ran).toBe(false);
      expect(result.refusal?.status).toBe(503);
      expect((await errorBody(result.refusal!)).code).toBe("auth_unavailable");
    }
  });

  it("answers 503 with a rate-limit message when the auth server throttles the key", async () => {
    bouncerEnv();
    stubAuth((url) =>
      url.pathname === "/api/principal"
        ? new Response(null, { status: 429 })
        : serveAuth(null)(url),
    );

    const result = await gate(TEXTURES_READ, bearer(KEY));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(503);
    const body = await errorBody(result.refusal!);
    // Paparazzi has no 429 code: the credential is valid and the caller should retry.
    expect(body.code).toBe("auth_unavailable");
    expect(body.message).toContain("limiting");
  });

  it("refuses a request with no credential at all with 401", async () => {
    bouncerEnv();
    stubAuth(serveAuth(principal()));

    const result = await gate(TEXTURES_READ, new Request("https://paparazzi.example.com/api/jobs"));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(401);
    expect((await errorBody(result.refusal!)).code).toBe("unauthorized");
  });

  it("makes an organization key the owner by its key id", async () => {
    bouncerEnv();
    const orgKey = principal({
      id: "key-9",
      kind: "apiKey",
      ownerUserId: null,
      orgId: "org-2",
      permissions: ["textures:read"],
    });
    stubAuth(serveAuth(orgKey));

    const result = await gate(TEXTURES_READ, bearer(KEY));
    expect(result.ran).toBe(true);
    expect(result.caller).toBe("key-9");
    expect(result.orgId).toBe("org-2");
  });
});

// --- Bouncer mode: sessions ---------------------------------------------------------

describe("Bouncer mode: sessions (mocked fetch)", () => {
  const cookie = { cookie: "__Secure-better-auth.session_token=abc.def" };

  it("accepts a session cookie on a read", async () => {
    bouncerEnv();
    stubAuth(serveAuth({ ...principal(), credentialKind: "session" }));

    const result = await gate(
      TEXTURES_READ,
      new Request("https://paparazzi.example.com/api/jobs/job-1", { headers: cookie }),
    );
    expect(result.ran).toBe(true);
    expect(result.caller).toBe("user-1");
  });

  it("refuses a cookie-authenticated write from a foreign origin with 403 (the kit's CSRF check)", async () => {
    bouncerEnv();
    stubAuth(serveAuth(principal()));

    const result = await gate(
      TEXTURES_CONVERT,
      new Request("https://paparazzi.example.com/api/jobs", {
        method: "POST",
        headers: { ...cookie, origin: "https://evil.example.com" },
      }),
    );
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(403);
    expect((await errorBody(result.refusal!)).code).toBe("forbidden");
  });
});

// --- Bouncer mode: OAuth access tokens (fake JWKS) ----------------------------------

describe("Bouncer mode: OAuth access tokens (fake JWKS)", () => {
  const userClaims: JWTPayload = {
    sub: "user-7",
    client_id: "client-1",
    scope: "openid textures:read textures:convert",
    roles: ["member"],
    entitlements: ["textures:read", "textures:convert"],
    org_id: "org-7",
  };

  it("accepts a token signed by the auth server: caller is sub, org is the claim", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));

    const result = await gate(TEXTURES_CONVERT, bearer(await accessToken(userClaims, audience)));
    expect(result.ran).toBe(true);
    expect(result.caller).toBe("user-7");
    expect(result.orgId).toBe("org-7");
    expect(result.principal?.credentialKind).toBe("accessToken");
  });

  it("narrows a token to its entitlements, so a read-only token cannot convert", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));
    const readOnly = {
      ...userClaims,
      entitlements: ["textures:read"],
    };

    const refused = await gate(TEXTURES_CONVERT, bearer(await accessToken(readOnly, audience)));
    expect(refused.ran).toBe(false);
    expect(refused.refusal?.status).toBe(403);
    expect((await errorBody(refused.refusal!)).code).toBe("forbidden");

    const read = await gate(TEXTURES_READ, bearer(await accessToken(readOnly, audience)));
    expect(read.ran).toBe(true);
  });

  it("refuses a token for another audience with 401", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));

    const result = await gate(
      TEXTURES_READ,
      bearer(await accessToken(userClaims, audience, { aud: "https://other.example.com" })),
    );
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(401);
    expect((await errorBody(result.refusal!)).code).toBe("unauthorized");
  });

  it("refuses an expired or forged token with 401", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));

    const expired = await gate(
      TEXTURES_READ,
      bearer(await accessToken(userClaims, audience, { exp: "-1m" })),
    );
    expect(expired.ran).toBe(false);
    expect(expired.refusal?.status).toBe(401);

    const forged = await new SignJWT(userClaims)
      .setProtectedHeader({ alg: "EdDSA", kid: "k2", typ: "at+jwt" })
      .setIssuer(AUTH)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(await generateKeyPair("EdDSA", { crv: "Ed25519" }).then((pair) => pair.privateKey));
    const unknown = await gate(TEXTURES_READ, bearer(forged));
    expect(unknown.ran).toBe(false);
    expect(unknown.refusal?.status).toBe(401);
  });

  it("refuses a token from the wrong issuer with 401, though its key is the trusted one", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));

    // Signed by the auth server's own key but claiming another issuer: only the kit's
    // issuer check tells this from a real token.
    const result = await gate(
      TEXTURES_READ,
      bearer(await accessToken(userClaims, audience, { iss: "https://evil.example.com" })),
    );
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(401);
    expect((await errorBody(result.refusal!)).code).toBe("unauthorized");
  });

  it("refuses an algorithm-confusion token with 401: the JWK is not an HMAC secret", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal()));

    // The classic confusion attack: the attacker takes the auth server's published
    // public key (the JWKS entry, kid and all) and signs an HS256 token with its raw
    // bytes as the HMAC secret. It is refused because jose will only verify HS256
    // against an `oct` JWK, and only when the JWK's pinned alg matches.
    const secret = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
    const confused = await new SignJWT(userClaims)
      .setProtectedHeader({ alg: "HS256", kid: "k1", typ: "at+jwt" })
      .setIssuer(AUTH)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(secret);
    const result = await gate(TEXTURES_READ, bearer(confused));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(401);
    expect((await errorBody(result.refusal!)).code).toBe("unauthorized");
  });

  it("answers 503 auth_unavailable, never access, when the JWKS cannot be fetched", async () => {
    const audience = bouncerEnv();
    stubAuth(serveAuth(principal(), true));

    const result = await gate(TEXTURES_READ, bearer(await accessToken(userClaims, audience)));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(503);
    expect((await errorBody(result.refusal!)).code).toBe("auth_unavailable");
  });
});

// --- Bouncer mode configuration -----------------------------------------------------

describe("Bouncer mode configuration", () => {
  it("answers 503 auth_unavailable when BOUNCER_AUTH_URL is set without BOUNCER_APP_URL", async () => {
    envValues.current = { BOUNCER_AUTH_URL: AUTH };
    stubAuth(serveAuth(principal()));

    const result = await gate(TEXTURES_READ, bearer(KEY));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(503);
    const body = await errorBody(result.refusal!);
    expect(body.code).toBe("auth_unavailable");
    expect(body.message).toContain("BOUNCER_APP_URL is not set");
  });

  it("answers 503 auth_unavailable when BOUNCER_APP_URL is set without BOUNCER_AUTH_URL, never token mode", async () => {
    // The dangerous half: with JWT_SECRET still present, a minted token would be
    // accepted by token mode's grant-everything gate. Half-switched Bouncer must
    // refuse both that token and a `bnc_` key, whose auth server is unnamed.
    envValues.current = {
      BOUNCER_APP_URL: "https://app.example.com",
      JWT_SECRET: TOKEN_SECRET,
    };
    stubAuth(serveAuth(principal()));

    const withToken = await gate(TEXTURES_READ, bearer(await mintedToken("alice")));
    expect(withToken.ran).toBe(false);
    expect(withToken.refusal?.status).toBe(503);
    expect((await errorBody(withToken.refusal!)).code).toBe("auth_unavailable");

    const withKey = await gate(TEXTURES_READ, bearer(KEY));
    expect(withKey.ran).toBe(false);
    expect(withKey.refusal?.status).toBe(503);
  });
});

// --- The app origin -----------------------------------------------------------------

describe("BOUNCER_APP_URL must be a bare origin", () => {
  it.each([
    ["a path", "https://app.example.com/paparazzi"],
    ["a double slash", "https://app.example.com//"],
    ["a query", "https://app.example.com?secret=abc"],
    ["an empty query", "https://app.example.com/?"],
    ["a fragment", "https://app.example.com#secret"],
    ["an empty fragment", "https://app.example.com#"],
    ["credentials", "https://user:secret@app.example.com"],
    ["a backslash", "https://app.example.com\\path"],
    ["surrounding space", " https://app.example.com "],
    ["another scheme", "ftp://app.example.com"],
    ["no host", "https://"],
  ])("answers 503 auth_unavailable for %s, never token mode", async (_name, appUrl) => {
    envValues.current = {
      BOUNCER_AUTH_URL: AUTH,
      BOUNCER_APP_URL: appUrl,
      JWT_SECRET: TOKEN_SECRET,
    };
    stubAuth(serveAuth(principal()));

    const result = await gate(TEXTURES_READ, bearer(await mintedToken("alice")));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(503);
    const body = await errorBody(result.refusal!);
    expect(body.code).toBe("auth_unavailable");
    expect(body.message).toContain("BOUNCER_APP_URL");
    expect(body.message).not.toContain(appUrl);
    expect(body.message).not.toContain("secret");
  });

  it.each(["https://app.example.com", "https://app.example.com/", "http://localhost:5173"])(
    "accepts %s",
    async (appUrl) => {
      envValues.current = { BOUNCER_AUTH_URL: AUTH, BOUNCER_APP_URL: appUrl };
      stubAuth(serveAuth(principal()));

      const result = await gate(TEXTURES_READ, bearer(KEY));
      expect(result.ran).toBe(true);
    },
  );
});

// --- Token mode (unchanged since M1) --------------------------------------------------

describe("token mode (the built-in self-hosting gate)", () => {
  it("accepts a minted token for any permission; the owner is sub, there is no org", async () => {
    tokenEnv();

    for (const permission of [TEXTURES_READ, TEXTURES_CONVERT] as Permission[]) {
      const result = await gate(permission, bearer(await mintedToken("alice")));
      expect(result.ran).toBe(true);
      expect(result.caller).toBe("alice");
      expect(result.orgId).toBeNull();
      expect(result.principal).toBeNull();
    }
  });

  it("refuses a missing, invalid or expired token with 401", async () => {
    tokenEnv();

    const missing = await gate(
      TEXTURES_READ,
      new Request("https://paparazzi.example.com/api/jobs"),
    );
    expect(missing.ran).toBe(false);
    expect((await errorBody(missing.refusal!)).message).toContain("Send a token");

    const invalid = await gate(TEXTURES_READ, bearer("not-a-token"));
    expect(invalid.ran).toBe(false);
    expect(invalid.refusal?.status).toBe(401);

    const wrongSecret = await sign(
      { sub: "alice", exp: Math.floor(Date.now() / 1000) + 60 },
      "another-secret-entirely-together",
      "HS256",
    );
    const foreign = await gate(TEXTURES_READ, bearer(wrongSecret));
    expect(foreign.ran).toBe(false);
    expect(foreign.refusal?.status).toBe(401);

    const expired = await gate(TEXTURES_READ, bearer(await mintedToken("alice", -1)));
    expect(expired.ran).toBe(false);
    expect(expired.refusal?.status).toBe(401);
  });

  it("answers 503 not_configured when no mode is configured", async () => {
    envValues.current = {};

    const result = await gate(TEXTURES_READ, bearer(await mintedToken("alice")));
    expect(result.ran).toBe(false);
    expect(result.refusal?.status).toBe(503);
    expect((await errorBody(result.refusal!)).code).toBe("not_configured");
  });
});

// --- callerCan -----------------------------------------------------------------------

describe("callerCan", () => {
  it("grants everything in token mode, and nothing for a malformed name", async () => {
    expect(callerCan("token", null, TEXTURES_CONVERT)).toBe(true);
    expect(callerCan("token", null, TEXTURES_READ)).toBe(true);
    // A malformed permission is a programming error; refuse, never grant.
    expect(callerCan("token", null, "not-a-permission" as Permission)).toBe(false);
    expect(callerCan("bouncer", principal(), "not-a-permission" as Permission)).toBe(false);
  });

  it("refuses a null principal in Bouncer mode: no principal never means grant-all", async () => {
    expect(callerCan("bouncer", null, TEXTURES_READ)).toBe(false);
    expect(callerCan("bouncer", null, TEXTURES_CONVERT)).toBe(false);
  });

  it("asks the principal's effective permissions in Bouncer mode", async () => {
    const readOnly = principal({ permissions: ["textures:read"] });
    expect(callerCan("bouncer", readOnly, TEXTURES_READ)).toBe(true);
    expect(callerCan("bouncer", readOnly, TEXTURES_CONVERT)).toBe(false);
  });
});
