import { Hono } from "hono";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Principal } from "@kiffcollective/bouncer-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { insertJobUnderCap, type NewJob, type Sql } from "../server/services/data/ownership.ts";
import { memorySql, seedUpload } from "./memory-sql.ts";
import * as permissionConstants from "../server/edge/permissions.ts";
import { TEXTURES_READ, TEXTURES_CONVERT } from "../server/edge/permissions.ts";

// The route wiring of the API gate, end to end (docs/research/auth-with-bouncer.md,
// plan stage P1): the real route files, mounted on Hono, driven by real requests.
//
// The database layer is the only thing faked: server/services/data/primary.ts is replaced
// with an in-memory SQLite loaded with the committed migrations (test/memory-sql.ts),
// so every ownership query the routes run is the real SQL on the real schema. Storage
// bindings are stubs that throw if touched: a refusal must happen before any access.
//
// What is covered per protected route: a missing caller (401), an under-permissioned
// caller (403), an unreachable auth server (503 auth_unavailable, never access), and a
// wrong owner (the same 404 as a missing row). The MCP route is driven through the
// real SDK handler with JSON-RPC requests, the way scripts/smoke-mcp.ts does it.

const AUTH = "https://auth.example.com";
const ALICE_KEY = "bnc_alice-key";
const BOB_KEY = "bnc_bob-key";
const PROTOCOL_VERSION = "2025-06-18";

// --- The environment and the database the routes see --------------------------------

const envValues = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }));
const dbState = vi.hoisted(() => ({ sql: null as unknown as Sql }));

vi.mock("void/env", () => ({
  env: new Proxy({}, { get: (_target, key: string) => envValues.current[key] }),
}));
vi.mock("cloudflare:workers", () => ({ env: new Proxy({}, { get: () => undefined }) }));
vi.mock("../server/services/data/primary.ts", () => ({
  primarySql: () => {
    if (dbState.sql === null) throw new Error("this test seeded no database");
    return dbState.sql;
  },
  readPartsFromPrimary: async (uploadId: string) => {
    const { results } = await dbState.sql
      .prepare(
        "SELECT part_number AS partNumber, etag FROM upload_parts WHERE upload_id = ? ORDER BY part_number",
      )
      .bind(uploadId)
      .all<{ partNumber: number; etag: string }>();
    return results;
  },
}));

beforeEach(() => {
  envValues.current = {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Bouncer mode with a fresh app origin per call, so every case builds a fresh kit. */
function bouncerEnv(): void {
  const audience = `https://app-${Math.random().toString(36).slice(2, 10)}.example.com`;
  envValues.current = { BOUNCER_AUTH_URL: AUTH, BOUNCER_APP_URL: audience };
}

function principal(id: string, permissions: string[], orgId: string | null): Principal {
  return {
    id,
    name: id,
    kind: "user",
    credentialKind: "apiKey",
    credentialId: `key-${id}`,
    ownerUserId: id,
    orgId,
    roles: ["member"],
    permissions: permissions as Principal["permissions"],
  };
}

const ALICE = principal("alice", [TEXTURES_READ, TEXTURES_CONVERT], "org-a");
const BOB = principal("bob", [TEXTURES_READ, TEXTURES_CONVERT], "org-b");
const NO_TEXTURES = principal("mallory", ["billing:read"], null);

/** Serves whichever principal the arriving key names; the auth server of the test. */
function stubAuth(): void {
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? new URL(input.url) : new URL(input);
    if (url.pathname === "/api/principal") {
      const auth = (init?.headers as Record<string, string>)?.authorization ?? "";
      const who = auth.endsWith(ALICE_KEY.slice(4))
        ? ALICE
        : auth.endsWith(BOB_KEY.slice(4))
          ? BOB
          : auth.endsWith("mallory-key")
            ? NO_TEXTURES
            : null;
      return Promise.resolve(
        who === null ? new Response(null, { status: 401 }) : Response.json({ principal: who }),
      );
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  });
}

/** The auth server cannot be reached at all. */
function stubAuthDown(): void {
  vi.stubGlobal("fetch", () => {
    throw new Error("network is down");
  });
}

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

// --- The mounted routes -------------------------------------------------------------

import * as uploadsIndex from "../routes/api/uploads/index.ts";
import * as uploadsId from "../routes/api/uploads/[id]/index.ts";
import * as uploadsComplete from "../routes/api/uploads/[id]/complete.ts";
import * as uploadsParts from "../routes/api/uploads/[id]/parts/[n].ts";
import * as jobsIndex from "../routes/api/jobs/index.ts";
import * as jobsId from "../routes/api/jobs/[id]/index.ts";
import * as jobsResult from "../routes/api/jobs/[id]/result.ts";
import * as mcp from "../routes/api/mcp.ts";

type Handler = (c: unknown) => Promise<Response>;

function mount(): Hono {
  const app = new Hono();
  const add = (method: string, path: string, handler: Handler) =>
    app.on(method, [path], handler as never);
  add("POST", "/api/uploads", uploadsIndex.POST as unknown as Handler);
  add("GET", "/api/uploads/:id", uploadsId.GET as unknown as Handler);
  add("DELETE", "/api/uploads/:id", uploadsId.DELETE as unknown as Handler);
  add("POST", "/api/uploads/:id/complete", uploadsComplete.POST as unknown as Handler);
  add("PUT", "/api/uploads/:id/parts/:n", uploadsParts.PUT as unknown as Handler);
  add("POST", "/api/jobs", jobsIndex.POST as unknown as Handler);
  add("GET", "/api/jobs/:id", jobsId.GET as unknown as Handler);
  add("GET", "/api/jobs/:id/result", jobsResult.GET as unknown as Handler);
  add("POST", "/api/mcp", mcp.POST as unknown as Handler);
  return app;
}

/**
 * IDs as the API's zod schemas accept them: routes and MCP tools validate upload and
 * job ids as UUIDs, so the seeded rows use UUID-shaped ids too.
 */
const UP_ALICE = "00000000-0000-7000-8000-0000000000a1";
const UP_NONE = "00000000-0000-7000-8000-0000000000b1";
const JOB_ALICE = "00000000-0000-7000-8000-0000000000c1";
const JOB_NONE = "00000000-0000-7000-8000-0000000000d1";

const ROUTES: Array<{ method: string; path: string }> = [
  { method: "POST", path: "/api/uploads" },
  { method: "GET", path: `/api/uploads/${UP_ALICE}` },
  { method: "DELETE", path: `/api/uploads/${UP_ALICE}` },
  { method: "PUT", path: `/api/uploads/${UP_ALICE}/parts/1` },
  { method: "POST", path: `/api/uploads/${UP_ALICE}/complete` },
  { method: "POST", path: "/api/jobs" },
  { method: "GET", path: `/api/jobs/${JOB_ALICE}` },
  { method: "GET", path: `/api/jobs/${JOB_ALICE}/result` },
];
// POST /api/mcp is deliberately not in this list: its gate is requireMcpCaller (the
// same authentication plus the route-level scope check of stage P2), so its matrix
// lives in the MCP describe below and test/mcp-oauth.test.ts.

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

// --- The refusal matrix -------------------------------------------------------------

describe("every protected route refuses the callers it must", () => {
  for (const { method, path } of ROUTES) {
    it(`${method} ${path}: 401 without a credential, 403 without the permission, 503 when auth is down`, async () => {
      const app = mount();

      // Missing caller.
      bouncerEnv();
      stubAuth();
      const missing = await call(app, method, path);
      expect(missing.status).toBe(401);
      expect(((await missing.json()) as { error: { code: string } }).error.code).toBe(
        "unauthorized",
      );

      // A valid credential that holds no Paparazzi permission at all.
      bouncerEnv();
      stubAuth();
      const underPrivileged = await call(app, method, path, `Bearer bnc_mallory-key`);
      expect(underPrivileged.status).toBe(403);
      expect(((await underPrivileged.json()) as { error: { code: string } }).error.code).toBe(
        "forbidden",
      );

      // The auth server unreachable: fail closed, never access.
      bouncerEnv();
      stubAuthDown();
      const down = await call(app, method, path, `Bearer ${BOB_KEY}`);
      expect(down.status).toBe(503);
      expect(((await down.json()) as { error: { code: string } }).error.code).toBe(
        "auth_unavailable",
      );
    });
  }

  it("a read-only key still reaches the read routes, and is refused only by the convert routes", async () => {
    const app = mount();
    await seedAlicesRows();
    bouncerEnv();

    // Alice's key, but read-only: she owns the rows, so the read routes answer 200
    // and every convert route refuses her at the gate.
    const readOnly = principal("alice", ["textures:read"], "org-a");
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? new URL(input.url) : new URL(input);
      if (url.pathname !== "/api/principal")
        return Promise.resolve(new Response(null, { status: 404 }));
      const auth = (init?.headers as Record<string, string>)?.authorization ?? "";
      return Promise.resolve(
        auth.endsWith(ALICE_KEY.slice(4))
          ? Response.json({ principal: readOnly })
          : new Response(null, { status: 401 }),
      );
    });

    const reads: Array<{ method: string; path: string }> = [
      { method: "GET", path: `/api/uploads/${UP_ALICE}` },
      { method: "GET", path: `/api/jobs/${JOB_ALICE}` },
    ];
    const converts: Array<{ method: string; path: string }> = [
      { method: "POST", path: "/api/uploads" },
      { method: "DELETE", path: `/api/uploads/${UP_ALICE}` },
      { method: "PUT", path: `/api/uploads/${UP_ALICE}/parts/1` },
      { method: "POST", path: `/api/uploads/${UP_ALICE}/complete` },
      { method: "POST", path: "/api/jobs" },
    ];

    // One assertion naming every route, so a failure says which one drifted.
    const readsSeen: Record<string, number> = {};
    for (const { method, path } of reads) {
      readsSeen[`${method} ${path}`] = (
        await call(app, method, path, `Bearer ${ALICE_KEY}`)
      ).status;
    }
    expect(readsSeen).toEqual(
      Object.fromEntries(reads.map(({ method, path }) => [`${method} ${path}`, 200])),
    );

    const convertsSeen: Record<string, string> = {};
    for (const { method, path } of converts) {
      const response = await call(
        app,
        method,
        path,
        `Bearer ${ALICE_KEY}`,
        method === "POST" || method === "PUT" ? "{}" : undefined,
      );
      convertsSeen[`${method} ${path}`] =
        `${response.status} ${((await response.json()) as { error: { code: string } }).error.code}`;
    }
    expect(convertsSeen).toEqual(
      Object.fromEntries(
        converts.map(({ method, path }) => [`${method} ${path}`, "403 forbidden"]),
      ),
    );
  });
});

// --- Wrong owners -------------------------------------------------------------------

/**
 * Compares a foreign-row refusal with a missing-row refusal. The decided behaviour
 * (DECISIONS 2026-12-10) is one code path, so the bodies match with the requested ID
 * templated out: the answer reveals nothing about whose row it is.
 */
function sameRefusal(foreign: string, missing: string, foreignId: string, missingId: string): void {
  expect(foreign.replaceAll(foreignId, "<id>")).toBe(missing.replaceAll(missingId, "<id>"));
}

/** Alice's rows, seeded through the same statements the routes' services use. */
async function seedAlicesRows(): Promise<void> {
  const db = memorySql();
  dbState.sql = db;
  await seedUpload(db, UP_ALICE, "alice", "org-a");
  const job: NewJob = {
    id: JOB_ALICE,
    owner: "alice",
    orgId: "org-a",
    inputs: JSON.stringify([UP_ALICE]),
    source: JSON.stringify({ kind: "png", dynamicRange: "sdr", mayBeAnimated: false }),
    inputKey: `uploads/${UP_ALICE}/input`,
    outputs: JSON.stringify([{ format: "bc7" }]),
    notes: "[]",
  };
  await insertJobUnderCap(db, job, 10);
}

describe("a foreign owner is refused exactly like a missing row", () => {
  beforeEach(async () => {
    await seedAlicesRows();
  });

  it("GET /api/uploads/:id answers Bob the same 404 as a missing upload", async () => {
    const app = mount();
    bouncerEnv();
    stubAuth();

    const foreign = await call(app, "GET", `/api/uploads/${UP_ALICE}`, `Bearer ${BOB_KEY}`);
    const missing = await call(app, "GET", `/api/uploads/${UP_NONE}`, `Bearer ${BOB_KEY}`);
    expect(foreign.status).toBe(404);
    sameRefusal(await foreign.text(), await missing.text(), UP_ALICE, UP_NONE);

    // Alice sees her own row through the same route and real SQL.
    const mine = await call(app, "GET", `/api/uploads/${UP_ALICE}`, `Bearer ${ALICE_KEY}`);
    expect(mine.status).toBe(200);
    expect(((await mine.json()) as { id: string }).id).toBe(UP_ALICE);
  });

  it("GET /api/jobs/:id answers Bob the same 404 as a missing job", async () => {
    const app = mount();
    bouncerEnv();
    stubAuth();

    const foreign = await call(app, "GET", `/api/jobs/${JOB_ALICE}`, `Bearer ${BOB_KEY}`);
    const missing = await call(app, "GET", `/api/jobs/${JOB_NONE}`, `Bearer ${BOB_KEY}`);
    expect(foreign.status).toBe(404);
    sameRefusal(await foreign.text(), await missing.text(), JOB_ALICE, JOB_NONE);

    const mine = await call(app, "GET", `/api/jobs/${JOB_ALICE}`, `Bearer ${ALICE_KEY}`);
    expect(mine.status).toBe(200);
  });

  it("GET /api/jobs/:id/result answers Bob 404 without touching storage", async () => {
    const app = mount();
    bouncerEnv();
    stubAuth();

    const response = await call(app, "GET", `/api/jobs/${JOB_ALICE}/result`, `Bearer ${BOB_KEY}`);
    expect(response.status).toBe(404);
    // The storage binding throws if reached, so reaching here is the assertion.
  });

  it("PUT parts, POST complete and DELETE refuse a foreign upload before storage", async () => {
    const app = mount();
    bouncerEnv();
    stubAuth();

    const part = await call(app, "PUT", `/api/uploads/${UP_ALICE}/parts/1`, `Bearer ${BOB_KEY}`);
    expect(part.status).toBe(404);

    const complete = await call(
      app,
      "POST",
      `/api/uploads/${UP_ALICE}/complete`,
      `Bearer ${BOB_KEY}`,
    );
    expect(complete.status).toBe(404);

    const abort = await call(app, "DELETE", `/api/uploads/${UP_ALICE}`, `Bearer ${BOB_KEY}`);
    expect(abort.status).toBe(404);
  });

  it("POST /api/jobs names a foreign upload exactly like a missing one", async () => {
    const app = mount();
    bouncerEnv();
    stubAuth();

    const body = JSON.stringify({ inputs: [UP_ALICE], outputs: [{ format: "bc7" }] });
    const foreign = await call(app, "POST", "/api/jobs", `Bearer ${BOB_KEY}`, body);
    const missing = await call(
      app,
      "POST",
      "/api/jobs",
      `Bearer ${BOB_KEY}`,
      JSON.stringify({ inputs: [UP_NONE], outputs: [{ format: "bc7" }] }),
    );

    // Both are the decided "No upload with ID" field error, the id being the only
    // difference; a foreign upload reveals no more than a missing one.
    expect(foreign.status).toBe(400);
    sameRefusal(await foreign.text(), await missing.text(), UP_ALICE, UP_NONE);
  });
});

// --- The MCP route through the real SDK ---------------------------------------------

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

describe("the MCP route", () => {
  it("refuses a missing caller and an unreachable auth server, like the HTTP routes", async () => {
    const app = mount();

    bouncerEnv();
    stubAuth();
    const missing = await rpc(app, undefined, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(missing.status).toBe(401);

    bouncerEnv();
    stubAuthDown();
    const down = await rpc(app, `Bearer ${BOB_KEY}`, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(down.status).toBe(503);
    expect(((down.message as { error?: { code?: string } }).error ?? {}).code).toBe(
      "auth_unavailable",
    );
  });

  it("refuses a key with no Paparazzi permission at the route with 403 insufficient_scope", async () => {
    const app = mount();
    bouncerEnv();
    stubAuth();

    // Stage P2 (DECISIONS 2026-12-11): the MCP route requires one of the two permissions
    // at the gate — such a caller can use no tool, so the refusal names both scopes in
    // one WWW-Authenticate challenge instead of failing once per tool. The read-only
    // case, whose route-level answer must stay 200, is pinned just below.
    const refused = await rpc(app, "Bearer bnc_mallory-key", "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(refused.status).toBe(403);
    expect(((refused.message as { error?: { code?: string } }).error ?? {}).code).toBe("forbidden");
    expect(refused.challenge).toContain('error="insufficient_scope"');
    expect(refused.challenge).toContain(`scope="${TEXTURES_READ} ${TEXTURES_CONVERT}"`);
  });

  it("a read-only key can read a job over MCP but not create an upload", async () => {
    await seedAlicesRows();
    const app = mount();
    bouncerEnv();

    const readOnly = principal("alice", ["textures:read"], "org-a");
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? new URL(input.url) : new URL(input);
      if (url.pathname !== "/api/principal")
        return Promise.resolve(new Response(null, { status: 404 }));
      const auth = (init?.headers as Record<string, string>)?.authorization ?? "";
      return Promise.resolve(
        auth.endsWith(ALICE_KEY.slice(4))
          ? Response.json({ principal: readOnly })
          : new Response(null, { status: 401 }),
      );
    });

    const status = await rpc(app, `Bearer ${ALICE_KEY}`, "tools/call", {
      name: "get_job_status",
      arguments: { jobId: JOB_ALICE },
    });
    const statusResult = status.message as {
      result?: { isError?: boolean; structuredContent?: { id?: string; status?: string } };
    };
    expect(statusResult.result?.isError).toBeUndefined();
    expect(statusResult.result?.structuredContent?.id).toBe(JOB_ALICE);
    expect(statusResult.result?.structuredContent?.status).toBe("queued");

    const convert = await rpc(app, `Bearer ${ALICE_KEY}`, "tools/call", {
      name: "create_upload",
      arguments: { fileName: "brick.png", size: 1024 },
    });
    const content =
      (convert.message as { result?: { content?: Array<{ text: string }> } }).result?.content ?? [];
    const error = JSON.parse(content[0]?.text ?? "{}") as { error: { code: string } };
    expect(error.error.code).toBe("forbidden");
  });

  it("answers a foreign job over MCP exactly like a missing one", async () => {
    await seedAlicesRows();
    const app = mount();
    bouncerEnv();
    stubAuth();

    const foreign = await rpc(app, `Bearer ${BOB_KEY}`, "tools/call", {
      name: "get_job_status",
      arguments: { jobId: JOB_ALICE },
    });
    const missing = await rpc(app, `Bearer ${BOB_KEY}`, "tools/call", {
      name: "get_job_status",
      arguments: { jobId: JOB_NONE },
    });

    // The tool error carries the same error JSON as the HTTP API, and a foreign job
    // differs from a missing one only by the id the caller themselves named.
    const foreignError = (foreign.message as { result?: { structuredContent?: unknown } }).result
      ?.structuredContent;
    const missingError = (missing.message as { result?: { structuredContent?: unknown } }).result
      ?.structuredContent;
    const foreignText = JSON.stringify(foreignError).replaceAll(JOB_ALICE, "<id>");
    const missingText = JSON.stringify(missingError).replaceAll(JOB_NONE, "<id>");
    expect(foreignText).toBe(missingText);
    expect(foreignText).toContain("not_found");
  });
});

// --- The wiring, pinned -------------------------------------------------------------

// Routes name permissions through the constants in server/edge/permissions.ts, so the scan
// resolves each argument to the string it means. A quoted literal or a name the module
// does not export resolves to a "?" marker instead: it can never equal an expected
// permission, so the scan fails rather than passing vacuously. (The module also exports
// ALL_PERMISSIONS, the list the MCP challenges read — not a permission itself, and no
// route could pass it anyway, since the gate's parameter type is one Permission.)
function permissionValues(): Map<string, string> {
  const entries: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(permissionConstants)) {
    if (typeof value === "string") entries.push([name, value]);
  }
  return new Map(entries);
}

function resolvePermission(argument: string, values: Map<string, string>): string {
  const name = argument.trim();
  return values.get(name) ?? `?${name}`;
}

function requireCallerPermissions(source: string, values: Map<string, string>): string[] {
  // requireCallerOrLink takes the permission first and the link operation second.
  return [...source.matchAll(/requireCaller(?:OrLink)?\(([^),]*)/g)]
    .map((match) => resolvePermission(match[1], values))
    .sort();
}

describe("the route files' permission wiring", () => {
  // The behavioral tests above prove what the gate does; this scan pins the wiring
  // itself, the way test/ownership.test.ts pins the owned getters. A new route that
  // forgets the gate (or a permission) fails here before it can ship unprotected.
  it("every protected route file names its permission; mcp checks per tool", () => {
    const root = join(import.meta.dirname, "..", "routes", "api");
    const values = permissionValues();

    type Expected = { file: string; permissions: string[] };
    const expected: Expected[] = [
      { file: join(root, "uploads", "index.ts"), permissions: [TEXTURES_CONVERT] },
      {
        file: join(root, "uploads", "[id]", "index.ts"),
        permissions: [TEXTURES_READ, TEXTURES_CONVERT],
      },
      { file: join(root, "uploads", "[id]", "complete.ts"), permissions: [TEXTURES_CONVERT] },
      { file: join(root, "uploads", "[id]", "info.ts"), permissions: [TEXTURES_READ] },
      { file: join(root, "uploads", "[id]", "parts", "[n].ts"), permissions: [TEXTURES_CONVERT] },
      { file: join(root, "jobs", "index.ts"), permissions: [TEXTURES_CONVERT] },
      { file: join(root, "jobs", "[id]", "index.ts"), permissions: [TEXTURES_READ] },
      { file: join(root, "jobs", "[id]", "result.ts"), permissions: [TEXTURES_READ] },
      { file: join(root, "jobs", "[id]", "preview.ts"), permissions: [TEXTURES_READ] },
      { file: join(root, "jobs", "[id]", "results", "[n].ts"), permissions: [TEXTURES_READ] },
    ];
    // A route file nobody listed would otherwise be scanned by nothing. The others are the
    // MCP route (checked below), the public routes and the probe (next test).
    const elsewhere = ["mcp.ts", "health.ts", "formats.ts", "presets.ts", join("m0", "probe.ts")];
    const routeFiles = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts"))
      .map((name) => join(root, name));
    expect(routeFiles.sort()).toEqual(
      [...expected.map(({ file }) => file), ...elsewhere.map((name) => join(root, name))].sort(),
    );
    // One assertion naming every file, so a failure says where the wiring drifted.
    const wiring = expected.map(({ file }) => {
      const found = requireCallerPermissions(readFileSync(file, "utf8"), values);
      return `${file}: ${found.join(" ")}`;
    });
    expect(wiring).toEqual(
      expected.map(({ file, permissions }) => `${file}: ${[...permissions].sort().join(" ")}`),
    );

    // Signed links reach the part upload and the two result routes, nothing else (SPEC 7.2).
    const linked = expected
      .map(({ file }) =>
        /requireCallerOrLink\([^,]*, "([a-z-]+)"\)/.exec(readFileSync(file, "utf8")),
      )
      .flatMap((match) => (match ? [match[1]] : []));
    expect(linked).toEqual(["put-parts", "get-result", "get-result"]);

    // The MCP route authenticates through its own gate, which wears the OAuth face
    // (server/edge/auth.ts, stage P2) and takes no string permission: each tool checks its
    // own through the same callerCan.
    const mcpFile = readFileSync(join(root, "mcp.ts"), "utf8");
    expect(mcpFile).toContain("defineHandler(requireMcpCaller(),");
    expect(mcpFile).not.toMatch(/McpCaller\("/);

    // The MCP tools check their own permissions, through the same callerCan as routes.
    const toolsFile = readFileSync(
      join(import.meta.dirname, "..", "server", "mcp", "tools.ts"),
      "utf8",
    );
    const guards = [...toolsFile.matchAll(/requirePermission\(context, ([^)]+)\)/g)].map((m) =>
      resolvePermission(m[1], values),
    );
    // create_upload, refresh_upload_links, complete_upload and submit_job convert.
    expect(guards.sort()).toEqual([
      TEXTURES_CONVERT,
      TEXTURES_CONVERT,
      TEXTURES_CONVERT,
      TEXTURES_CONVERT,
      TEXTURES_READ,
      TEXTURES_READ,
      TEXTURES_READ,
      TEXTURES_READ,
      TEXTURES_READ,
      TEXTURES_READ,
    ]);
  });

  it("the wiring scan rejects a literal or unknown permission", () => {
    const values = permissionValues();

    // A constant names its permission, so a route that uses one is accepted.
    expect(requireCallerPermissions("requireCaller(TEXTURES_READ)", values)).toEqual([
      TEXTURES_READ,
    ]);

    // A quoted literal and an unknown name do not resolve to a permission, so a route
    // that used either could never match the expected wiring above.
    expect(requireCallerPermissions('requireCaller("textures:read")', values)).toEqual([
      '?"textures:read"',
    ]);
    expect(requireCallerPermissions("requireCaller(TEXTURES_ADMIN)", values)).toEqual([
      "?TEXTURES_ADMIN",
    ]);
    expect(requireCallerPermissions("requireCaller()", values)).toEqual(["?"]);
  });

  it("health, formats, presets and the OAuth metadata route stay public; the probe route keeps its own gate", () => {
    const root = join(import.meta.dirname, "..", "routes", "api");
    const publicFiles = [
      join(root, "health.ts"),
      join(root, "formats.ts"),
      join(root, "presets.ts"),
      // The MCP discovery document (RFC 9728) is public by design (stage P2).
      join(import.meta.dirname, "..", "routes", ".well-known", "oauth-protected-resource.ts"),
    ].map((file) => ({
      file,
      gated: readFileSync(file, "utf8").includes("requireCaller"),
    }));
    expect(publicFiles).toEqual([
      { file: join(root, "health.ts"), gated: false },
      { file: join(root, "formats.ts"), gated: false },
      { file: join(root, "presets.ts"), gated: false },
      {
        file: join(
          import.meta.dirname,
          "..",
          "routes",
          ".well-known",
          "oauth-protected-resource.ts",
        ),
        gated: false,
      },
    ]);
    // routes/api/m0/probe.ts is the temporary M0 regression route with its own bearer
    // check (docs/TODO.md); it is excluded from the scan above on purpose.
    expect(readdirSync(join(root, "m0"))).toContain("probe.ts");
  });
});
