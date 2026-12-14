import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { Principal } from "@kiffcollective/bouncer-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { TEXTURES_CONVERT, TEXTURES_READ } from "../server/edge/permissions.ts";
import type { Sql } from "../server/services/data/ownership.ts";
import { memoryBucket } from "./memory-bucket.ts";
import { memoryDrizzle, memorySql } from "./memory-sql.ts";

// Organization ownership (docs/SPEC.md 9), through the real routes and MCP tools in
// Bouncer mode. The auth server is a stub whose answers a test can change, which is how
// a member is removed. D1 is an in-memory SQLite, R2 a map, the queue a no-op.

const SECRET = "a-link-signing-secret-of-32-chars-or-more";
const ORIGIN = "http://localhost";
const CAP = 2;

const envValues = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const state = vi.hoisted(() => ({ sql: null as unknown as Sql, db: null as unknown as object }));

vi.mock("void/env", () => ({
  env: new Proxy({}, { get: (_target, key: string) => envValues.current[key] }),
}));
vi.mock("cloudflare:workers", () => ({ env: new Proxy({}, { get: () => undefined }) }));
vi.mock("void/storage", () => ({ createStorage: (bucket: unknown) => bucket }));
vi.mock("void/queues", () => ({ queues: { jobs: { send: async () => {} } } }));
vi.mock("void/db", async () => {
  const { and, eq, lt, sql } = await import("drizzle-orm");
  const db = new Proxy(
    {},
    { get: (_target, key) => (state.db as Record<PropertyKey, Function>)[key].bind(state.db) },
  );
  return { db, and, eq, lt, sql };
});
vi.mock("../server/services/data/primary.ts", () => ({
  primarySql: () => state.sql,
  readPartsFromPrimary: async (uploadId: string) => {
    const { results } = await state.sql
      .prepare(
        "SELECT part_number AS partNumber, etag FROM upload_parts WHERE upload_id = ? ORDER BY part_number",
      )
      .bind(uploadId)
      .all<{ partNumber: number; etag: string }>();
    return results;
  },
}));

import * as uploadsIndex from "../routes/api/uploads/index.ts";
import * as uploadsId from "../routes/api/uploads/[id]/index.ts";
import * as complete from "../routes/api/uploads/[id]/complete.ts";
import * as parts from "../routes/api/uploads/[id]/parts/[n].ts";
import * as jobsIndex from "../routes/api/jobs/index.ts";
import * as jobsId from "../routes/api/jobs/[id]/index.ts";
import * as result from "../routes/api/jobs/[id]/result.ts";
import * as mcp from "../routes/api/mcp.ts";
import { claimJob, finishJob } from "../server/services/jobs/lifecycle.ts";

// --- Who is calling -----------------------------------------------------------------

function principal(id: string, orgId: string | null, extra: Partial<Principal> = {}): Principal {
  return {
    id,
    name: id,
    kind: "user",
    credentialKind: "apiKey",
    credentialId: `key-${id}`,
    ownerUserId: id,
    orgId,
    roles: ["member"],
    permissions: [TEXTURES_READ, TEXTURES_CONVERT],
    ...extra,
  };
}

/** What the auth server answers for `Bearer bnc_<name>`. Tests change entries. */
let keys: Record<string, Principal> = {};

beforeEach(() => {
  keys = {
    alice: principal("alice", "org-a"),
    amy: principal("amy", "org-a"),
    // An organization key: Bouncer names the key itself as the id.
    orgKey: principal("key-9", "org-a", { kind: "apiKey", ownerUserId: null, name: null }),
    bob: principal("bob", "org-b"),
    carol: principal("carol", null),
    dave: principal("dave", null),
  };
  const sqlite = new DatabaseSync(":memory:");
  state.sql = memorySql(sqlite);
  state.db = memoryDrizzle(sqlite);
  uploads = memoryBucket();
  outputs = memoryBucket();
  envValues.current = {
    BOUNCER_AUTH_URL: "https://auth.example.com",
    BOUNCER_APP_URL: ORIGIN,
    LINK_SIGNING_SECRET: SECRET,
    MAX_CONCURRENT_JOBS_PER_OWNER: CAP,
  };
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    const header = (init?.headers as Record<string, string> | undefined)?.authorization ?? "";
    const found = keys[header.slice("Bearer bnc_".length)];
    return found ? Response.json({ principal: found }) : new Response(null, { status: 401 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// --- The app ------------------------------------------------------------------------

let uploads = memoryBucket();
let outputs = memoryBucket();

/** `who` names a key; leave it out for a signed link, which sends no header. */
async function send(
  method: string,
  url: string,
  who?: string,
  body?: BodyInit,
  headers: Record<string, string> = {},
): Promise<Response> {
  const app = new Hono();
  const add = (verb: string, path: string, handler: unknown) =>
    app.on(verb, [path], handler as never);
  add("POST", "/api/uploads", uploadsIndex.POST);
  add("GET", "/api/uploads/:id", uploadsId.GET);
  add("DELETE", "/api/uploads/:id", uploadsId.DELETE);
  add("POST", "/api/uploads/:id/complete", complete.POST);
  add("PUT", "/api/uploads/:id/parts/:n", parts.PUT);
  add("POST", "/api/jobs", jobsIndex.POST);
  add("GET", "/api/jobs/:id", jobsId.GET);
  add("GET", "/api/jobs/:id/result", result.GET);
  add("POST", "/api/mcp", mcp.POST);
  const auth: Record<string, string> = who ? { authorization: `Bearer bnc_${who}` } : {};
  return app.request(url, { method, headers: { ...auth, ...headers }, body }, {
    UPLOADS: uploads,
    OUTPUTS: outputs,
  } as never);
}

async function tool(who: string, name: string, args: unknown) {
  const response = await send(
    "POST",
    `${ORIGIN}/api/mcp`,
    who,
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
  );
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .find((line) => line.startsWith("data:"))!
        .slice(5)
    : text;
  const answer = (JSON.parse(json) as { result: Record<string, any> }).result;
  return { isError: answer.isError === true, value: answer.structuredContent };
}

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpA8QAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const length = { "content-length": String(PNG.length) };

async function createUpload(who: string): Promise<string> {
  const response = await send(
    "POST",
    "/api/uploads",
    who,
    JSON.stringify({ fileName: "brick.png", size: PNG.length }),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

const putPart = (who: string, id: string) =>
  send("PUT", `/api/uploads/${id}/parts/1`, who, PNG as BodyInit, length);

async function completeUpload(who: string): Promise<string> {
  const id = await createUpload(who);
  expect((await putPart(who, id)).status).toBe(200);
  expect((await send("POST", `/api/uploads/${id}/complete`, who)).status).toBe(200);
  return id;
}

const submit = (who: string, uploadId: string) =>
  send(
    "POST",
    "/api/jobs",
    who,
    JSON.stringify({ inputs: [uploadId], outputs: [{ format: "bc7" }] }),
  );

async function submitted(who: string, uploadId: string): Promise<string> {
  const response = await submit(who, uploadId);
  expect(response.status).toBe(202);
  return ((await response.json()) as { id: string }).id;
}

/** The queue consumer's part. */
async function succeed(jobId: string): Promise<void> {
  outputs.objects.set("out", new TextEncoder().encode("DDS"));
  await claimJob(jobId);
  await finishJob(jobId, {
    ok: true,
    results: [{ key: "out", bytes: 3 }],
    steps: [],
    sandboxSeconds: 1,
  });
}

/** Every way to reach an existing upload and job, as one caller: the statuses seen. */
async function everyAccess(who: string, openId: string, doneId: string, jobId: string) {
  const http = {
    getUpload: (await send("GET", `/api/uploads/${openId}`, who)).status,
    putPart: (await putPart(who, openId)).status,
    complete: (await send("POST", `/api/uploads/${openId}/complete`, who)).status,
    abort: (await send("DELETE", `/api/uploads/${openId}`, who)).status,
    // A foreign input is a field error, the same as a missing one.
    submit: (await submit(who, doneId)).status,
    getJob: (await send("GET", `/api/jobs/${jobId}`, who)).status,
    result: (await send("GET", `/api/jobs/${jobId}/result`, who)).status,
  };
  const tools: Record<string, boolean> = {};
  for (const [name, args] of [
    ["refresh_upload_links", { uploadId: openId }],
    ["complete_upload", { uploadId: openId }],
    ["submit_job", { inputs: [doneId], outputs: [{ format: "bc7" }] }],
    ["get_job_status", { jobId }],
    ["get_result", { jobId }],
  ] as const) {
    tools[name] = (await tool(who, name, args)).isError;
  }
  return { http, tools };
}

const REFUSED_TOOLS = {
  refresh_upload_links: true,
  complete_upload: true,
  submit_job: true,
  get_job_status: true,
  get_result: true,
};
const NOT_FOUND = {
  getUpload: 404,
  putPart: 404,
  complete: 404,
  abort: 404,
  submit: 400,
  getJob: 404,
  result: 404,
};

/** One open upload, one complete upload and one succeeded job, all made by `who`. */
async function rows(who: string) {
  const openId = await createUpload(who);
  const doneId = await completeUpload(who);
  const jobId = await submitted(who, doneId);
  await succeed(jobId);
  return { openId, doneId, jobId };
}

describe("an organization's rows", () => {
  for (const [maker, other] of [
    ["alice", "orgKey"],
    ["orgKey", "amy"],
    ["alice", "amy"],
  ]) {
    it(`made by ${maker} are fully usable by ${other}`, async () => {
      const { openId, doneId, jobId } = await rows(maker);
      expect((await send("GET", `/api/uploads/${openId}`, other)).status).toBe(200);
      expect((await send("GET", `/api/jobs/${jobId}`, other)).status).toBe(200);
      expect((await send("GET", `/api/jobs/${jobId}/result`, other)).status).toBe(200);
      expect((await tool(other, "get_job_status", { jobId })).isError).toBe(false);

      // Links another caller of the organization asks for work, though the row is not theirs.
      const link = await tool(other, "get_result", { jobId });
      expect((await send("GET", link.value.downloadUrl)).status).toBe(200);
      const upload = await tool(other, "refresh_upload_links", { uploadId: openId });
      const url = upload.value.partUrlTemplate.replace("{n}", "1") as string;
      expect((await send("PUT", url, undefined, PNG as BodyInit, length)).status).toBe(200);

      expect((await send("POST", `/api/uploads/${openId}/complete`, other)).status).toBe(200);
      expect((await submit(other, doneId)).status).toBe(202);
    });
  }

  for (const outsider of ["bob", "carol"]) {
    it(`are not there for ${outsider}, over HTTP or MCP`, async () => {
      const { openId, doneId, jobId } = await rows("alice");
      expect(await everyAccess(outsider, openId, doneId, jobId)).toEqual({
        http: NOT_FOUND,
        tools: REFUSED_TOOLS,
      });
    });
  }

  it("are gone for the member who made them once Bouncer reports them removed", async () => {
    const { openId, doneId, jobId } = await rows("alice");
    keys.alice = principal("alice", null);
    expect(await everyAccess("alice", openId, doneId, jobId)).toEqual({
      http: NOT_FOUND,
      tools: REFUSED_TOOLS,
    });
    // They stay with the organization.
    expect((await send("GET", `/api/jobs/${jobId}`, "amy")).status).toBe(200);
  });

  it("need the permission as well as the membership", async () => {
    const { jobId, openId } = await rows("alice");
    keys.amy = principal("amy", "org-a", { permissions: [TEXTURES_READ] });
    expect((await send("GET", `/api/jobs/${jobId}`, "amy")).status).toBe(200);
    expect((await send("DELETE", `/api/uploads/${openId}`, "amy")).status).toBe(403);
    keys.amy = principal("amy", "org-a", { permissions: [] });
    expect((await send("GET", `/api/jobs/${jobId}`, "amy")).status).toBe(403);
  });

  // Documents a limit of signed links: there is no credential to ask Bouncer about.
  it("keep a removed member's issued link working until it expires, and issue no new one", async () => {
    const { jobId } = await rows("alice");
    const link = await tool("alice", "get_result", { jobId });
    keys.alice = principal("alice", null);
    expect((await send("GET", link.value.downloadUrl)).status).toBe(200);
    expect((await tool("alice", "get_result", { jobId })).isError).toBe(true);
  });
});

describe("personal rows", () => {
  it("stay with their user, even among callers with no organization", async () => {
    const { openId, doneId, jobId } = await rows("carol");
    expect(await everyAccess("dave", openId, doneId, jobId)).toEqual({
      http: NOT_FOUND,
      tools: REFUSED_TOOLS,
    });
  });

  it("are still their user's through a credential that names an organization", async () => {
    const { jobId } = await rows("carol");
    keys.carol = principal("carol", "org-a");
    expect((await send("GET", `/api/jobs/${jobId}`, "carol")).status).toBe(200);
    expect((await send("GET", `/api/jobs/${jobId}`, "alice")).status).toBe(404);
  });
});

describe("the running-job limit", () => {
  it("counts an organization's jobs together, whichever key submitted them", async () => {
    const input = await completeUpload("alice");
    await submitted("alice", input);
    const second = await submitted("orgKey", input);

    const refused = await submit("amy", input);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("Your organization already has 2 jobs");
    expect((await submit("alice", input)).status).toBe(409);

    // Another organization has its own limit.
    await submitted("bob", await completeUpload("bob"));

    await succeed(second);
    await submitted("amy", input);
  });

  it("counts personal jobs per user, apart from the organization's", async () => {
    const mine = await completeUpload("carol");
    await submitted("carol", mine);
    await submitted("carol", mine);
    expect((await submit("carol", mine)).status).toBe(409);
    await submitted("dave", await completeUpload("dave"));

    // The same user with an organization credential counts against the organization.
    keys.carol = principal("carol", "org-a");
    await submitted("carol", mine);
  });
});

describe("token-mode callers (no organisation) cannot see org rows by owner value", () => {
  it("a caller with orgId=null cannot see an organisation's upload even when owner equals their id", async () => {
    // aliceToken has id="alice" but no organisation (token mode).
    keys.aliceToken = principal("alice", null);

    // Create rows under alice (org-a member).
    const { openId, doneId } = await rows("alice");

    // aliceToken's id matches the owner value, but has no orgId.
    expect((await send("GET", `/api/uploads/${openId}`, "aliceToken")).status).toBe(404);
    expect((await send("GET", `/api/uploads/${doneId}`, "aliceToken")).status).toBe(404);

    // The upload is still there for org members.
    expect((await send("GET", `/api/uploads/${openId}`, "amy")).status).toBe(200);
  });

  it("a caller with orgId=null cannot see an organisation's job even when owner equals their id", async () => {
    keys.aliceToken = principal("alice", null);

    const { jobId } = await rows("alice");

    // Same id as the owner, but token mode: no access.
    expect((await send("GET", `/api/jobs/${jobId}`, "aliceToken")).status).toBe(404);
    expect((await send("GET", `/api/jobs/${jobId}/result`, "aliceToken")).status).toBe(404);
    expect((await tool("aliceToken", "get_job_status", { jobId })).isError).toBe(true);

    // Still accessible to org members.
    expect((await send("GET", `/api/jobs/${jobId}`, "amy")).status).toBe(200);
  });
});

describe("legacy rows (pre-organisation ownership, org_id null) stay personal", () => {
  /** Insert a legacy upload with org_id=NULL directly into the database. */
  async function seedLegacyUpload(db: Sql, id: string, ownerId: string): Promise<void> {
    await db
      .prepare(
        "INSERT INTO uploads (id, owner, org_id, status, file_name, size, part_size, part_count, " +
          "object_key, r2_upload_id) VALUES (?, ?, NULL, 'complete', 'legacy.png', 100, 67108864, 1, ?, 'r2-legacy')",
      )
      .bind(id, ownerId, `uploads/${id}/input`)
      .run();
  }

  /** Insert a legacy job with org_id=NULL directly into the database. */
  async function seedLegacyJob(
    db: Sql,
    id: string,
    ownerId: string,
    uploadId: string,
  ): Promise<void> {
    await db
      .prepare(
        "INSERT INTO jobs (id, owner, org_id, status, inputs, source, input_key, outputs, notes) " +
          "VALUES (?, ?, NULL, 'succeeded', ?, ?, ?, ?, ?)",
      )
      .bind(
        id,
        ownerId,
        JSON.stringify([uploadId]),
        JSON.stringify({ kind: "png", dynamicRange: "sdr", mayBeAnimated: false }),
        `uploads/${uploadId}/input`,
        JSON.stringify([{ format: "bc7" }]),
        "[]",
      )
      .run();
  }

  it("a legacy upload owned by an API key id is reachable by that key only", async () => {
    const legacyId = "legacy-up-1";
    const ownerId = "legacyKey";

    // Seed a legacy row: org_id is NULL, owner is the key id.
    await seedLegacyUpload(state.sql, legacyId, ownerId);

    // The owning key can see it.
    keys[ownerId] = principal(ownerId, null);
    expect((await send("GET", `/api/uploads/${legacyId}`, ownerId)).status).toBe(200);

    // Org members cannot see it.
    expect((await send("GET", `/api/uploads/${legacyId}`, "alice")).status).toBe(404);

    // Other personal callers cannot see it.
    expect((await send("GET", `/api/uploads/${legacyId}`, "carol")).status).toBe(404);
  });

  it("a legacy job owned by an API key id is reachable by that key only", async () => {
    const legacyUploadId = "legacy-up-2";
    const legacyJobId = "legacy-job-1";
    const ownerId = "legacyKey2";

    // Seed a legacy upload first (needed because submit validates the upload exists).
    await seedLegacyUpload(state.sql, legacyUploadId, ownerId);
    // Then seed a legacy job.
    await seedLegacyJob(state.sql, legacyJobId, ownerId, legacyUploadId);

    // The owning key can see the job.
    keys[ownerId] = principal(ownerId, null);
    expect((await send("GET", `/api/jobs/${legacyJobId}`, ownerId)).status).toBe(200);

    // Org members cannot see it.
    expect((await send("GET", `/api/jobs/${legacyJobId}`, "alice")).status).toBe(404);

    // Other personal callers cannot see it.
    expect((await send("GET", `/api/jobs/${legacyJobId}`, "carol")).status).toBe(404);
  });
});
