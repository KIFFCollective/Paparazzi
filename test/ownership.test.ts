import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type SQLInputValue, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import type { ApiError } from "../server/services/errors.ts";
import {
  type NewJob,
  type Sql,
  insertJobUnderCap,
  ownedJob,
  ownedUpload,
  readUploadOwnedBy,
} from "../server/services/ownership.ts";

// Ownership and the submit cap (docs/SPEC.md 9), tested against the real SQL.
//
// services/ownership.ts takes its database as a parameter and imports nothing from
// Void, so a plain Node test can run its queries against node:sqlite (a Node built-in,
// no dependency to add) loaded with the committed D1 migrations: the same schema D1
// gets, and the same single-statement cap check the Worker runs. What is left untested
// here is only the one-line wiring that hands ownership.ts the primary session.

const MIGRATIONS = fileURLToPath(new URL("../db/migrations", import.meta.url));

/** An in-memory SQLite with the committed migrations applied, speaking the Sql dialect. */
function memorySql(): Sql {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files) {
    // The drizzle-kit breakpoint markers start with `--`, so each file is plain SQL.
    sqlite.exec(readFileSync(join(MIGRATIONS, name), "utf8"));
  }
  return {
    prepare(query: string) {
      const statement = sqlite.prepare(query);
      return {
        bind: (...values: unknown[]) => {
          const args = values as SQLInputValue[];
          return {
            all: async <T>() => ({
              results: statement.all(...args) as unknown as T[],
            }),
            run: async () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
          };
        },
      };
    },
  };
}

/** A job as storeJob builds one, with just enough content to be a realistic row. */
function newJob(id: string, owner: string): NewJob {
  return {
    id,
    owner,
    inputs: JSON.stringify(["00000000-0000-7000-8000-000000000001"]),
    source: JSON.stringify({ kind: "png", dynamicRange: "sdr", mayBeAnimated: false }),
    inputKey: `uploads/${id}/input`,
    outputs: JSON.stringify([{ format: "bc7" }]),
    notes: "[]",
  };
}

async function insertUpload(db: Sql, id: string, owner: string): Promise<void> {
  await db
    .prepare(
      "INSERT INTO uploads (id, owner, status, file_name, size, part_size, part_count, " +
        "object_key, r2_upload_id) VALUES (?, ?, 'open', 'input.png', 1, 67108864, 1, ?, 'r2-id')",
    )
    .bind(id, owner, `uploads/${id}/input`)
    .run();
}

/** The error a refused call threw, or a test failure if it did not throw. */
async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error("expected the call to be refused");
}

async function setJobStatus(db: Sql, id: string, status: string): Promise<void> {
  await db.prepare("UPDATE jobs SET status = ? WHERE id = ?").bind(status, id).run();
}

describe("owned reads refuse a second owner", () => {
  it("answers a foreign job exactly like a missing one (same ID, same 404)", async () => {
    const db = memorySql();

    // The same job ID, first with no row behind it, then with another owner's row.
    const missing = await refusal(ownedJob(db, "job-1", "bob"));
    await insertJobUnderCap(db, newJob("job-1", "alice"), 10);
    const foreign = await refusal(ownedJob(db, "job-1", "bob"));

    // The exact body a client sees, so nothing about another owner's row leaks out.
    expect(foreign.toBody()).toEqual(missing.toBody());
    expect(foreign.status).toBe(404);
    expect(foreign.code).toBe("not_found");

    const mine = await ownedJob(db, "job-1", "alice");
    expect(mine.owner).toBe("alice");
  });

  it("answers a foreign upload exactly like a missing one (same ID, same 404)", async () => {
    const db = memorySql();

    const missing = await refusal(ownedUpload(db, "up-1", "bob"));
    await insertUpload(db, "up-1", "alice");
    const foreign = await refusal(ownedUpload(db, "up-1", "bob"));

    expect(foreign.toBody()).toEqual(missing.toBody());
    expect(foreign.status).toBe(404);

    const mine = await ownedUpload(db, "up-1", "alice");
    expect(mine.owner).toBe("alice");
  });

  it("hands submit the same undefined for a foreign upload as for a missing one", async () => {
    const db = memorySql();
    await insertUpload(db, "up-1", "alice");

    expect(await readUploadOwnedBy(db, "up-1", "alice")).toBeDefined();
    expect(await readUploadOwnedBy(db, "up-1", "bob")).toBeUndefined();
    expect(await readUploadOwnedBy(db, "up-none", "bob")).toBeUndefined();
  });
});

describe("the per-owner concurrency cap", () => {
  it("lets one of two submits at once through and refuses the other", async () => {
    const db = memorySql();
    const submits = await Promise.all([
      insertJobUnderCap(db, newJob("job-1", "alice"), 1),
      insertJobUnderCap(db, newJob("job-2", "alice"), 1),
    ]);
    const stored = submits.filter((job) => job !== undefined);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.status).toBe("queued");
  });

  it("refuses a submit at the cap and leaves other owners alone", async () => {
    const db = memorySql();
    await insertJobUnderCap(db, newJob("job-1", "alice"), 1);

    expect(await insertJobUnderCap(db, newJob("job-2", "alice"), 1)).toBeUndefined();
    const theirs = await insertJobUnderCap(db, newJob("job-3", "bob"), 1);
    expect(theirs?.id).toBe("job-3");
  });

  it("counts queued and running jobs, and frees the slot once one finishes", async () => {
    const db = memorySql();
    await insertJobUnderCap(db, newJob("job-1", "alice"), 1);

    // Running counts too: it holds a whole sandbox.
    await setJobStatus(db, "job-1", "running");
    expect(await insertJobUnderCap(db, newJob("job-2", "alice"), 1)).toBeUndefined();

    // A finished job no longer counts, whatever way it finished.
    await setJobStatus(db, "job-1", "succeeded");
    expect(await insertJobUnderCap(db, newJob("job-3", "alice"), 1)).toBeDefined();
    await setJobStatus(db, "job-3", "failed");
    expect(await insertJobUnderCap(db, newJob("job-4", "alice"), 1)).toBeDefined();
  });
});

describe("sandbox seconds", () => {
  it("are null while queued and recorded on the row once the job finishes", async () => {
    const db = memorySql();
    const queued = await insertJobUnderCap(db, newJob("job-1", "alice"), 1);
    expect(queued?.sandboxSeconds).toBeNull();

    // What finishJob writes for a finished job (the column the migration added).
    await db
      .prepare("UPDATE jobs SET status = 'succeeded', sandbox_seconds = 12.5 WHERE id = ?")
      .bind("job-1")
      .run();
    const finished = await ownedJob(db, "job-1", "alice");
    expect(finished.status).toBe("succeeded");
    expect(finished.sandboxSeconds).toBe(12.5);
  });
});
