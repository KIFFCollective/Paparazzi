import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { RETENTION_DAYS, lifecycleFiles } from "../server/services/results/retention.ts";

describe("retention", () => {
  it("keeps the committed R2 rule files in step with retention.ts", () => {
    // Fails after a period changes until `node scripts/r2-lifecycle.ts` is rerun.
    for (const [bucket, expected] of Object.entries(lifecycleFiles())) {
      const path = resolve("infra/r2", `${bucket}.lifecycle.json`);
      expect(JSON.parse(readFileSync(path, "utf8")), path).toEqual(expected);
    }
  });

  it("writes maxAge in seconds", () => {
    const outputs = lifecycleFiles()["paparazzi-outputs"].rules[0];
    expect(outputs.deleteObjectsTransition?.condition.maxAge).toBe(RETENTION_DAYS.results * 86_400);
  });
});
