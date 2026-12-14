import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { sign } from "hono/jwt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  LINK_TTL_SECONDS,
  signLink,
  usableLinkSecret,
  verifyLink,
} from "../server/services/results/links.ts";
import { localFileName, shellQuote, uploadCommand } from "../server/services/commands.ts";
import type { Sql } from "../server/services/data/ownership.ts";
import { memoryBucket } from "./memory-bucket.ts";
import { memoryDrizzle, memorySql } from "./memory-sql.ts";

// Signed links (docs/SPEC.md 7.2): one conversion driven through the MCP route, where
// every file moves over a URL a tool returned, with no Authorization header. The routes
// and services are the real ones; D1 is an in-memory SQLite, R2 is a map and the queue
// consumer is played by the test.

const SECRET = "a-link-signing-secret-of-32-chars-or-more";
const JWT_SECRET = "a-test-jwt-secret-that-is-long-enough";
const ORIGIN = "http://localhost";

const envValues = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const state = vi.hoisted(() => ({
  sql: null as unknown as Sql,
  db: null as unknown as object,
  queued: [] as string[],
}));

vi.mock("void/env", () => ({
  env: new Proxy({}, { get: (_target, key: string) => envValues.current[key] }),
}));
vi.mock("cloudflare:workers", () => ({ env: new Proxy({}, { get: () => undefined }) }));
vi.mock("void/storage", () => ({ createStorage: (bucket: unknown) => bucket }));
vi.mock("void/queues", () => ({
  queues: { jobs: { send: async ({ jobId }: { jobId: string }) => state.queued.push(jobId) } },
}));
// The drizzle queries of the services run against the same SQLite as the raw ones.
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

import * as parts from "../routes/api/uploads/[id]/parts/[n].ts";
import * as uploadsId from "../routes/api/uploads/[id]/index.ts";
import * as jobsId from "../routes/api/jobs/[id]/index.ts";
import * as result from "../routes/api/jobs/[id]/result.ts";
import * as numbered from "../routes/api/jobs/[id]/results/[n].ts";
import * as mcp from "../routes/api/mcp.ts";
import * as presets from "../routes/api/presets.ts";
import { claimJob, finishJob } from "../server/services/jobs/jobs.ts";
import { blockSizeWarning } from "../server/services/plan/warnings.ts";

let uploads = memoryBucket();
let outputs = memoryBucket();

beforeEach(() => {
  const sqlite = new DatabaseSync(":memory:");
  state.sql = memorySql(sqlite);
  state.db = memoryDrizzle(sqlite);
  state.queued = [];
  uploads = memoryBucket();
  outputs = memoryBucket();
  envValues.current = {
    JWT_SECRET,
    LINK_SIGNING_SECRET: SECRET,
    MAX_CONCURRENT_JOBS_PER_OWNER: 3,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

function mount(): Hono {
  const app = new Hono();
  const add = (method: string, path: string, handler: unknown) =>
    app.on(method, [path], handler as never);
  add("GET", "/api/uploads/:id", uploadsId.GET);
  add("DELETE", "/api/uploads/:id", uploadsId.DELETE);
  add("PUT", "/api/uploads/:id/parts/:n", parts.PUT);
  add("GET", "/api/jobs/:id", jobsId.GET);
  add("GET", "/api/jobs/:id/result", result.GET);
  add("GET", "/api/jobs/:id/results/:n", numbered.GET);
  add("POST", "/api/mcp", mcp.POST);
  // An ungated Void handler returns a plain object, which Void's router turns into JSON.
  const listed = presets.GET as unknown as () => object;
  app.get("/api/presets", (c) => c.json(listed()));
  return app;
}

/** A request as a shell would send it: only what is passed in. */
async function send(url: string, init: RequestInit = {}): Promise<Response> {
  return mount().request(url, init, { UPLOADS: uploads, OUTPUTS: outputs } as never);
}

async function bearer(subject: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `Bearer ${await sign({ sub: subject, exp }, JWT_SECRET, "HS256")}`;
}

async function rpc(
  method: string,
  params: unknown,
  subject = "alice",
): Promise<Record<string, any>> {
  const response = await send(`${ORIGIN}/api/mcp`, {
    method: "POST",
    headers: {
      authorization: await bearer(subject),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .find((line) => line.startsWith("data:"))!
        .slice(5)
    : text;
  return (JSON.parse(json) as { result: Record<string, any> }).result;
}

async function tool(name: string, args: unknown, subject = "alice") {
  const answer = await rpc("tools/call", { name, arguments: args }, subject);
  return { isError: answer.isError === true, value: answer.structuredContent };
}

/** Enough of a PNG for the sniffer: the signature, then IHDR for a 1 x 1 RGBA image. */
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpA8QAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function put(url: string, bytes: Uint8Array, headers: Record<string, string> = {}) {
  return send(url, {
    method: "PUT",
    headers: { "content-length": String(bytes.length), ...headers },
    body: bytes as BodyInit,
  });
}

async function createUpload() {
  return (await tool("create_upload", { fileName: "brick.png", size: PNG.length })).value;
}

/** The URL inside a returned curl command. */
function urlIn(command: string): string {
  return /'(http[^']+)'/.exec(command)![1];
}

describe("presets", () => {
  it("are listed by GET /api/presets, without a token, and by list_presets", async () => {
    const response = await send(`${ORIGIN}/api/presets`);
    expect(response.status).toBe(200);
    const listed = (await response.json()) as { presets: { id: string }[] };
    expect(listed.presets.map((preset) => preset.id)).toEqual(["unity", "godot", "web-ktx2"]);

    const answer = await tool("list_presets", {});
    expect(answer.isError).toBe(false);
    expect(answer.value).toEqual(listed);
  });
});

describe("an LZMA result", () => {
  it("is named .dds.lzma by get_result and in Content-Disposition", async () => {
    const created = await createUpload();
    await put(urlIn(created.command), PNG);
    await tool("complete_upload", { uploadId: created.id });
    const submitted = (
      await tool("submit_job", { inputs: [created.id], outputs: [{ compression: "lzma" }] })
    ).value;
    outputs.objects.set("out", new Uint8Array([0x5d]));
    await claimJob(submitted.id);
    await finishJob(submitted.id, {
      ok: true,
      results: [{ key: "out", bytes: 1 }],
      steps: [],
      sandboxSeconds: 1,
    });

    const done = (await tool("get_result", { jobId: submitted.id })).value;
    expect(done.fileName).toBe(`${submitted.id}.dds.lzma`);
    const download = await send(done.downloadUrl);
    expect(download.headers.get("content-disposition")).toBe(
      `attachment; filename="${submitted.id}.dds.lzma"`,
    );
  });
});

describe("a job with several outputs", () => {
  async function threeFiles() {
    const created = await createUpload();
    await put(urlIn(created.command), PNG);
    await tool("complete_upload", { uploadId: created.id });
    const submitted = (
      await tool("submit_job", {
        inputs: [created.id],
        outputs: [{ preset: "web-ktx2" }, { format: "bc7", compression: "lzma" }],
      })
    ).value;
    const results = ["desktop", "phone", "wrapped"].map((name) => {
      const bytes = new TextEncoder().encode(name);
      outputs.objects.set(name, bytes);
      return { key: name, bytes: bytes.length };
    });
    await claimJob(submitted.id);
    await finishJob(submitted.id, { ok: true, results, steps: [], sandboxSeconds: 1 });
    return submitted;
  }

  it("answers get_result with a signed link for every file", async () => {
    const job = await threeFiles();
    expect(job.outputs.map((output: { format: string }) => output.format)).toEqual([
      "bc7",
      "astc_4x4",
      "bc7",
    ]);

    const done = (await tool("get_result", { jobId: job.id })).value;
    const names = done.results.map((file: { fileName: string }) => file.fileName);
    expect(names).toEqual([`${job.id}.ktx2`, `${job.id}-1.ktx2`, `${job.id}-2.dds.lzma`]);
    expect(done.downloadUrl).toBe(done.results[0].downloadUrl);
    expect(done.downloadUrl).toContain(`/api/jobs/${job.id}/result?`);
    const bodies = [];
    for (const file of done.results) {
      const download = await send(file.downloadUrl);
      expect(download.headers.get("content-disposition")).toContain(file.fileName);
      bodies.push(await download.text());
    }
    expect(bodies).toEqual(["desktop", "phone", "wrapped"]);

    const status = (await tool("get_job_status", { jobId: job.id })).value;
    expect(status.results).toBeUndefined();
  });

  it("signs a link for one file only", async () => {
    const job = await threeFiles();
    const done = (await tool("get_result", { jobId: job.id })).value;
    const [first, second, third] = done.results.map(
      (file: { downloadUrl: string }) => new URL(file.downloadUrl),
    );
    for (const url of [
      `${ORIGIN}${second.pathname}${first.search}`,
      `${ORIGIN}${first.pathname}${second.search}`,
      `${ORIGIN}${third.pathname}${second.search}`,
    ]) {
      expect((await send(url)).status).toBe(401);
    }
  });

  it("serves /results/:n with the header, and 404 past the end or once expired", async () => {
    const job = await threeFiles();
    const get = async (path: string) =>
      send(`${ORIGIN}/api/jobs/${job.id}${path}`, {
        headers: { authorization: await bearer("alice") },
      });
    expect(await (await get("/results/0")).text()).toBe("desktop");
    expect(await (await get("/result")).text()).toBe("desktop");
    expect(await (await get("/results/2")).text()).toBe("wrapped");
    for (const path of ["/results/3", "/results/-1", "/results/x"]) {
      expect((await get(path)).status).toBe(404);
    }
    await state.sql.prepare("UPDATE jobs SET status = 'expired' WHERE id = ?").bind(job.id).run();
    for (const path of ["/result", "/results/0", "/results/2"]) {
      expect((await get(path)).status).toBe(404);
    }
  });

  it("ignores a stored file that no output describes", async () => {
    const job = await threeFiles();
    const extra = JSON.stringify(Array.from({ length: 4 }, () => ({ key: "desktop", bytes: 7 })));
    await state.sql.prepare("UPDATE jobs SET results = ? WHERE id = ?").bind(extra, job.id).run();
    expect((await tool("get_result", { jobId: job.id })).value.results).toHaveLength(3);
    const past = await send(`${ORIGIN}/api/jobs/${job.id}/results/3`, {
      headers: { authorization: await bearer("alice") },
    });
    expect(past.status).toBe(404);

    await state.sql.prepare("UPDATE jobs SET results = '[]' WHERE id = ?").bind(job.id).run();
    const none = await tool("get_result", { jobId: job.id });
    expect(none.isError).toBe(true);
    expect(none.value.error.code).toBe("not_found");
  });

  it("still serves a job stored before there were several results", async () => {
    const job = await threeFiles();
    await state.sql.prepare("UPDATE jobs SET results = NULL WHERE id = ?").bind(job.id).run();
    const done = (await tool("get_result", { jobId: job.id })).value;
    expect(done.results).toHaveLength(1);
    expect(await (await send(done.downloadUrl)).text()).toBe("desktop");
  });
});

describe("one conversion through MCP using only the returned URLs", () => {
  it("uploads, completes, converts, waits and downloads with no header", async () => {
    const created = await createUpload();
    expect(created.command).toContain("curl -g -sS --fail-with-body -T 'brick.png'");
    expect(Date.parse(created.linksExpireAt)).toBeGreaterThan(Date.now());

    expect((await put(urlIn(created.command), PNG)).status).toBe(200);

    const completed = (await tool("complete_upload", { uploadId: created.id })).value;
    expect(completed.status).toBe("complete");
    expect(completed.partUrlTemplate).toBeUndefined();

    const submitted = (
      await tool("submit_job", { inputs: [created.id], outputs: [{ format: "bc7" }] })
    ).value;
    expect(submitted.nextStep).toContain("get_job_status");
    expect(state.queued).toEqual([submitted.id]);

    // The queue consumer's part.
    const texture = new TextEncoder().encode("DDS texture bytes");
    outputs.objects.set("out", texture);
    await claimJob(submitted.id);
    await finishJob(submitted.id, {
      ok: true,
      results: [{ key: "out", bytes: texture.length }],
      steps: [],
      sandboxSeconds: 1,
    });

    const status = (await tool("get_job_status", { jobId: submitted.id })).value;
    expect(status.status).toBe("succeeded");
    expect(status.resultUrl).toBeUndefined();
    expect(status.nextStep).toContain("get_result");

    const done = (await tool("get_result", { jobId: submitted.id })).value;
    expect(done.command).toBe(`curl -g -fsS -o '${done.fileName}' '${done.downloadUrl}'`);
    const download = await send(done.downloadUrl);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("DDS texture bytes");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(download.headers.get("cache-control")).toBe("private, no-store");

    const range = await send(done.downloadUrl, { headers: { range: "bytes=0-2" } });
    expect(await range.text()).toBe("DDS");
    expect(range.headers.get("cache-control")).toBe("private, no-store");

    // The signature reaches nothing but its own operation on its own row.
    const query = new URL(done.downloadUrl).search;
    for (const [method, path] of [
      ["GET", `/api/jobs/${submitted.id}${query}`],
      ["GET", `/api/uploads/${created.id}${query}`],
      ["DELETE", `/api/uploads/${created.id}${query}`],
    ]) {
      expect((await send(`${ORIGIN}${path}`, { method })).status).toBe(401);
    }
    const other = done.downloadUrl.replace(submitted.id, created.id);
    expect((await send(other)).status).toBe(401);
  });

  it("relays a conversion warning from the job status and the result", async () => {
    const created = await createUpload();
    await put(urlIn(created.command), PNG);
    await tool("complete_upload", { uploadId: created.id });
    const submitted = (
      await tool("submit_job", { inputs: [created.id], outputs: [{ format: "bc7" }] })
    ).value;

    const warning = blockSizeWarning("bc7", { width: 63, height: 64 })!;
    await claimJob(submitted.id);
    await finishJob(submitted.id, {
      ok: true,
      results: [{ key: "out", bytes: 4 }],
      steps: [],
      sandboxSeconds: 1,
      notes: ["An ordinary note.", warning],
    });

    const status = (await tool("get_job_status", { jobId: submitted.id })).value;
    expect(status.warnings).toEqual([warning]);
    expect(status.notes).toEqual(["An ordinary note."]);
    const done = (await tool("get_result", { jobId: submitted.id })).value;
    expect(done.warnings).toEqual([warning]);

    // The HTTP job view is the same view.
    const headers = { authorization: await bearer("alice") };
    const view = await send(`${ORIGIN}/api/jobs/${submitted.id}`, { headers });
    expect(((await view.json()) as { warnings: string[] }).warnings).toEqual([warning]);
  });

  it("refuses links that are altered, expired, moved or used for something else", async () => {
    const first = await createUpload();
    const second = await createUpload();
    const url = first.partUrlTemplate.replace("{n}", "1") as string;

    expect(
      (
        await put(
          url.replace(/.$/, (c) => (c === "0" ? "1" : "0")),
          PNG,
        )
      ).status,
    ).toBe(401);
    expect((await put(url.replace(/expires=(\d+)/, "expires=9999999999"), PNG)).status).toBe(401);
    expect((await put(url.replace(first.id, second.id), PNG)).status).toBe(401);
    expect((await send(`${ORIGIN}/api/jobs/${first.id}/result${new URL(url).search}`)).status).toBe(
      401,
    );
    expect(uploads.objects.size).toBe(0);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + (LINK_TTL_SECONDS + 1) * 1000);
    const expired = await put(url, PNG);
    expect(expired.status).toBe(401);
    expect(await expired.text()).toContain("refresh_upload_links");

    const fresh = (await tool("refresh_upload_links", { uploadId: first.id })).value;
    expect((await put(urlIn(fresh.command), PNG)).status).toBe(200);
    const nothingLeft = (await tool("refresh_upload_links", { uploadId: first.id })).value;
    expect(nothingLeft.command).toBeUndefined();
    expect(nothingLeft.nextStep).toContain("complete_upload");
  });

  it("issues links only to the owner", async () => {
    const mine = await createUpload();
    const foreign = await tool("refresh_upload_links", { uploadId: mine.id }, "bob");
    expect(foreign.isError).toBe(true);
    expect(foreign.value.error.code).toBe("not_found");
  });

  it("keeps header auth working on the same routes, signed URL or not", async () => {
    const created = await createUpload();
    const url = created.partUrlTemplate.replace("{n}", "1") as string;
    const authorization = await bearer("alice");
    expect((await put(url.split("?")[0], PNG, { authorization })).status).toBe(200);
    expect((await put(url, PNG, { authorization })).status).toBe(200);
    // A header decides on its own: a bad one is not rescued by a good signature.
    expect((await put(url, PNG, { authorization: "Bearer nonsense" })).status).toBe(401);
  });
});

describe("without a usable LINK_SIGNING_SECRET", () => {
  for (const secret of [undefined, "", "too-short"]) {
    it(`behaves as before (secret: ${JSON.stringify(secret) ?? "unset"})`, async () => {
      const signed = (await createUpload()).partUrlTemplate.replace("{n}", "1") as string;
      envValues.current.LINK_SIGNING_SECRET = secret;

      expect((await put(signed, PNG)).status).toBe(401);
      const created = await createUpload();
      expect(created.partUrlTemplate).toBe(`${ORIGIN}/api/uploads/${created.id}/parts/{n}`);
      expect(created.command).toBeUndefined();
      const listed = await rpc("tools/list", {});
      const names = (listed.tools as Array<{ name: string }>).map((entry) => entry.name);
      expect(names).not.toContain("refresh_upload_links");
    });
  }
});

describe("the signature", () => {
  it("covers the operation, row, owner and expiry", async () => {
    const link = new URLSearchParams((await signLink(SECRET, "put-parts", "row", "alice")).query);
    const expires = link.get("expires")!;
    const signature = link.get("signature")!;
    const check = (op: "put-parts" | "get-result", row: string, owner: string, key = SECRET) =>
      verifyLink(key, op, row, owner, expires, signature);

    expect(await check("put-parts", "row", "alice")).toBe(true);
    expect(await check("get-result", "row", "alice")).toBe(false);
    expect(await check("put-parts", "other", "alice")).toBe(false);
    expect(await check("put-parts", "row", "bob")).toBe(false);
    expect(await check("put-parts", "row", "alice", `${SECRET}x`)).toBe(false);
    expect(usableLinkSecret("x".repeat(31))).toBeUndefined();
  });

  it("is quoted safely next to any file name", () => {
    expect(shellQuote("it's $(here).png")).toBe(`'it'\\''s $(here).png'`);
  });
});

describe("file names in upload commands", () => {
  const id = "0192f0c0-0000-7000-8000-0000abcdef12";
  const command = (fileName: string, partCount: number) =>
    uploadCommand({
      id,
      fileName,
      partSize: 5,
      partCount,
      urlTemplate: "https://example.com/parts/{n}?expires=1&signature=ab",
      parts: [1],
    });
  const hostile = [
    "a'b $(calc).png",
    "a\u2019; calc; \u2018.png",
    'a"b.png',
    "$(rm -rf ~).png",
    "`calc`.png",
    "a;calc&.png",
    "a\ncalc.png",
    "-K.png",
    "@secrets",
    "../../x.png",
    "-",
    ".",
    "x.png'$(calc)",
  ];

  for (const name of hostile) {
    it(`leaves ${JSON.stringify(name)} out of the command`, () => {
      const local = localFileName(name, id);
      expect(local).toMatch(/^paparazzi-input-abcdef12(\.png)?$/);
      for (const partCount of [1, 3]) {
        expect(command(name, partCount)).toBe(command(local, partCount));
      }
    });
  }

  it("keeps a harmless name and single quotes the URL", () => {
    expect(command("brick wall_01.png", 1)).toBe(
      "curl -g -sS --fail-with-body -T 'brick wall_01.png' " +
        "'https://example.com/parts/1?expires=1&signature=ab'",
    );
    expect(command("brick.png", 3)).toContain(
      `'https://example.com/parts/'"$n"'?expires=1&signature=ab'`,
    );
  });

  it("tells the client to copy a file whose name was replaced", async () => {
    const { value } = await tool("create_upload", {
      fileName: "a'b $(calc).png",
      size: PNG.length,
    });
    expect(value.command).not.toContain("calc");
    expect(value.nextStep).toContain("copy your file to that name");
    expect((await put(urlIn(value.command), PNG)).status).toBe(200);
  });
});
