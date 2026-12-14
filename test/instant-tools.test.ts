import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { sign } from "hono/jwt";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { LINK_TTL_SECONDS } from "../server/services/results/links.ts";
import type { Sql } from "../server/services/data/ownership.ts";
import {
  RETENTION_DAYS,
  SECONDS_PER_DAY,
  previewKey,
} from "../server/services/results/retention.ts";
import { memoryBucket } from "./memory-bucket.ts";
import { memoryDrizzle, memorySql } from "./memory-sql.ts";

// inspect_upload, get_preview and their HTTP routes, and the expiry rules they share with
// signed links (docs/SPEC.md 6.1 and 7.3). Routes and services are the real ones; D1 is
// an in-memory SQLite, R2 is a map and the Images binding is a stand-in.

const JWT_SECRET = "a-test-jwt-secret-that-is-long-enough";
const ORIGIN = "http://localhost";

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
  readPartsFromPrimary: async () => [{ partNumber: 1, etag: "etag-1" }],
}));

import * as infoRoute from "../routes/api/uploads/[id]/info.ts";
import * as previewRoute from "../routes/api/jobs/[id]/preview.ts";
import * as resultRoute from "../routes/api/jobs/[id]/result.ts";
import * as mcp from "../routes/api/mcp.ts";
import { claimJob, finishJob } from "../server/services/jobs/lifecycle.ts";

let uploads = memoryBucket();
let outputs = memoryBucket();
let info: (stream: ReadableStream) => Promise<object>;

beforeEach(() => {
  const sqlite = new DatabaseSync(":memory:");
  state.sql = memorySql(sqlite);
  state.db = memoryDrizzle(sqlite);
  uploads = memoryBucket();
  outputs = memoryBucket();
  info = async () => ({ width: 1, height: 1, format: "image/png" });
  envValues.current = {
    JWT_SECRET,
    LINK_SIGNING_SECRET: "a-link-signing-secret-of-32-chars-or-more",
    MAX_CONCURRENT_JOBS_PER_OWNER: 3,
  };
});

async function send(path: string, subject = "alice", init: RequestInit = {}) {
  const app = new Hono();
  app.get("/api/uploads/:id/info", infoRoute.GET as never);
  app.get("/api/jobs/:id/preview", previewRoute.GET as never);
  app.get("/api/jobs/:id/result", resultRoute.GET as never);
  app.post("/api/mcp", mcp.POST as never);
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const headers = new Headers(init.headers);
  if (subject) {
    headers.set("authorization", `Bearer ${await sign({ sub: subject, exp }, JWT_SECRET)}`);
  }
  const env = {
    UPLOADS: uploads,
    OUTPUTS: outputs,
    IMAGES: { info: (s: ReadableStream) => info(s) },
  };
  return app.request(`${ORIGIN}${path}`, { ...init, headers }, env as never);
}

async function tool(name: string, args: unknown, subject = "alice") {
  const response = await send("/api/mcp", subject, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .find((line) => line.startsWith("data:"))!
        .slice(5)
    : text;
  const { result } = JSON.parse(json) as { result: Record<string, any> };
  return {
    isError: result.isError === true,
    value: result.structuredContent,
    content: result.content as Array<Record<string, string>>,
  };
}

/** A complete upload of `bytes`, stored directly. */
async function upload(kind: string, bytes: Uint8Array, size = bytes.length) {
  const id = crypto.randomUUID();
  await state.sql
    .prepare(
      "INSERT INTO uploads (id, owner, status, file_name, size, part_size, part_count, " +
        "object_key, r2_upload_id, kind, dynamic_range, may_be_animated) " +
        "VALUES (?, 'alice', 'complete', 'in', ?, 67108864, 1, ?, 'r2', ?, 'sdr', 0)",
    )
    .bind(id, size, `uploads/${id}/input`, kind)
    .run();
  uploads.objects.set(`uploads/${id}/input`, bytes);
  return id;
}

/** A PNG's signature, IHDR with the given colour type, then the named chunks. */
function png(colourType: number, chunks: Array<[string, number[]]> = [["IDAT", [0]]]) {
  const header = [0, 0, 0, 1, 0, 0, 0, 1, 8, colourType, 0, 0, 0];
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (const [type, data] of [["IHDR", header], ...chunks] as Array<[string, number[]]>) {
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, data.length);
    // The CRC is left zero: nothing here checks it.
    bytes.push(...length, ...Buffer.from(type), ...data, 0, 0, 0, 0);
  }
  return new Uint8Array(bytes);
}

/** An APNG's animation control chunk: the frame count, then how often to play it. */
const acTL = (frames: number): [string, number[]] => ["acTL", [0, 0, 0, frames, 0, 0, 0, 0]];

const age = (table: "uploads" | "jobs", id: string, seconds: number) =>
  state.sql
    .prepare(`UPDATE ${table} SET updated_at = unixepoch() - ? WHERE id = ?`)
    .bind(seconds, id)
    .run();

describe("inspect_upload", () => {
  it("answers with the stored facts, the header's and the binding's dimensions", async () => {
    const id = await upload("png", png(6));
    const expected = {
      uploadId: id,
      fileName: "in",
      kind: "png",
      dynamicRange: "sdr",
      bytes: png(6).length,
      width: 1,
      height: 1,
      alpha: true,
      frames: 1,
      mayBeAnimated: false,
      notes: [],
    };
    expect((await tool("inspect_upload", { uploadId: id })).value).toEqual(expected);
    expect(await (await send(`/api/uploads/${id}/info`)).json()).toEqual(expected);
  });

  it("leaves alpha out when the header does not settle it", async () => {
    const id = await upload("png", png(3));
    expect((await tool("inspect_upload", { uploadId: id })).value.alpha).toBeUndefined();
  });

  it("answers without dimensions when the free Images limit is reached", async () => {
    info = async () => {
      throw Object.assign(new Error("limit"), { code: 9422 });
    };
    const id = await upload("png", png(2));
    const answer = await tool("inspect_upload", { uploadId: id });
    expect(answer.isError).toBe(false);
    expect(answer.value.width).toBeUndefined();
    expect(answer.value.notes).toEqual([expect.stringContaining("monthly free limit")]);
  });

  it("does not call the binding for other formats or files over 20 MB", async () => {
    let calls = 0;
    info = async () => ({ width: ++calls });
    const exr = await upload("exr", png(0));
    const large = await upload("png", png(2), 20_000_001);
    for (const id of [exr, large]) {
      const answer = await tool("inspect_upload", { uploadId: id });
      expect(answer.value.width).toBeUndefined();
      expect(answer.value.notes).toHaveLength(1);
    }
    expect(calls).toBe(0);
  });

  it("counts an APNG's frames, and leaves them out when the chunks do not settle it", async () => {
    const animated = await upload("png", png(6, [acTL(12), ["IDAT", [0]]]));
    const answer = await tool("inspect_upload", { uploadId: animated });
    // The count is the file's; a job treats every PNG as a still image, and says so.
    expect(answer.value).toMatchObject({ frames: 12, mayBeAnimated: false });
    expect(answer.value.notes).toEqual([expect.stringContaining("only its default image")]);
    // A colour profile larger than the old 256-byte read, then the image.
    const profile: [string, number[]] = ["iCCP", Array.from({ length: 1000 }, () => 1)];
    const still = await upload("png", png(6, [profile, ["IDAT", [0]]]));
    expect((await tool("inspect_upload", { uploadId: still })).value.frames).toBe(1);
    const unsettled = await upload(
      "png",
      png(6, [["iCCP", Array.from({ length: 70_000 }, () => 1)]]),
    );
    expect((await tool("inspect_upload", { uploadId: unsettled })).value.frames).toBeUndefined();
  });

  it("reads the whole file for dimensions once, not on every call", async () => {
    let calls = 0;
    info = async () => ({ width: ++calls, height: 1 });
    const id = await upload("png", png(2));
    for (let call = 0; call < 3; call++) {
      expect((await tool("inspect_upload", { uploadId: id })).value.width).toBe(1);
    }
    expect(calls).toBe(1);
  });

  it("does not retry a failed read at once, only an hour later", async () => {
    let calls = 0;
    info = async () => {
      calls++;
      throw new Error("unreadable");
    };
    const id = await upload("png", png(2));
    const first = (await tool("inspect_upload", { uploadId: id })).value;
    expect((await tool("inspect_upload", { uploadId: id })).value).toEqual(first);
    expect(calls).toBe(1);
    vi.useFakeTimers({ now: Date.now() + 61 * 60 * 1000, toFake: ["Date"] });
    info = async () => ({ width: 7, height: 7 });
    expect((await tool("inspect_upload", { uploadId: id })).value.width).toBe(7);
    vi.useRealTimers();
  });

  it("is the owner's only, and refuses an expired upload even before the sweeper", async () => {
    const id = await upload("png", png(2));
    expect((await send(`/api/uploads/${id}/info`, "bob")).status).toBe(404);
    await age("uploads", id, RETENTION_DAYS.uploads * SECONDS_PER_DAY);
    const response = await send(`/api/uploads/${id}/info`);
    expect(response.status).toBe(409);
    expect((await tool("inspect_upload", { uploadId: id })).isError).toBe(true);
  });
});

describe("complete_upload", () => {
  it("refuses an expired upload, even before the sweeper says so", async () => {
    const id = await upload("png", png(2));
    await state.sql.prepare("UPDATE uploads SET status = 'open' WHERE id = ?").bind(id).run();
    await state.sql
      .prepare("UPDATE uploads SET created_at = unixepoch() - ? WHERE id = ?")
      .bind(RETENTION_DAYS.unfinishedUploads * SECONDS_PER_DAY, id)
      .run();
    const answer = await tool("complete_upload", { uploadId: id });
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer.content)).toContain("has expired");
  });
});

/** A succeeded job with one result and, unless `of` is null, a preview. */
async function finishedJob(of: "texture" | "source" | null = "texture") {
  const id = await upload("png", png(6));
  const submitted = await tool("submit_job", { inputs: [id], outputs: [{ format: "bc7" }] });
  const jobId = submitted.value.id as string;
  outputs.objects.set("out", new TextEncoder().encode("DDS"));
  if (of) {
    outputs.objects.set(previewKey(jobId), new TextEncoder().encode("WEBP"));
    outputs.metadata.set(previewKey(jobId), { of });
  }
  await claimJob(jobId);
  await finishJob(jobId, {
    ok: true,
    results: [{ key: "out", bytes: 3 }],
    steps: [],
    sandboxSeconds: 1,
  });
  return jobId;
}

describe("previews", () => {
  it("come back from get_preview as a picture that says what it shows", async () => {
    for (const of of ["texture", "source"] as const) {
      const jobId = await finishedJob(of);
      const answer = await tool("get_preview", { jobId });
      expect(answer.value).toMatchObject({ jobId, of, bytes: 4 });
      expect(answer.value.note).toContain(of === "texture" ? "compression" : "not the encoded");
      expect(answer.content[1]).toEqual({
        type: "image",
        mimeType: "image/webp",
        data: Buffer.from("WEBP").toString("base64"),
      });
    }
  });

  it("are served as an attachment with nosniff, to the owner only", async () => {
    const jobId = await finishedJob("source");
    const response = await send(`/api/jobs/${jobId}/preview`);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(response.headers.get("paparazzi-preview-of")).toBe("source");
    expect(await response.text()).toBe("WEBP");
    expect((await send(`/api/jobs/${jobId}/preview`, "bob")).status).toBe(404);
    // No signed link reaches a preview.
    const link = await tool("get_result", { jobId });
    const query = new URL(link.value.downloadUrl).search;
    expect((await send(`/api/jobs/${jobId}/preview${query}`, "")).status).toBe(401);
  });

  it("answer 404 when the job has none", async () => {
    const jobId = await finishedJob(null);
    expect((await send(`/api/jobs/${jobId}/preview`)).status).toBe(404);
  });

  it("go with the result, even before the sweeper says so", async () => {
    const jobId = await finishedJob();
    await age("jobs", jobId, RETENTION_DAYS.results * SECONDS_PER_DAY);
    for (const path of ["preview", "result"]) {
      expect((await send(`/api/jobs/${jobId}/${path}`)).status).toBe(404);
    }
    expect((await tool("get_preview", { jobId })).isError).toBe(true);
    expect((await tool("get_result", { jobId })).isError).toBe(true);
  });
});

describe("a signed link near the end of its result", () => {
  it("expires with the result, not 15 minutes later", async () => {
    const jobId = await finishedJob();
    const left = 60;
    expect(left).toBeLessThan(LINK_TTL_SECONDS);
    await age("jobs", jobId, RETENTION_DAYS.results * SECONDS_PER_DAY - left);
    const { value } = await tool("get_result", { jobId });
    const lasts = Date.parse(value.linksExpireAt) - Date.now();
    expect(lasts).toBeLessThanOrEqual(left * 1000);
    expect(lasts).toBeGreaterThan(0);
  });
});
