// Writes the R2 lifecycle rule files in infra/r2/ from the retention periods in
// server/services/results/retention.ts. Run it after changing a period, then apply the files
// with wrangler (infra/r2/README.md).
//
//   node scripts/r2-lifecycle.ts

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { lifecycleFiles } from "../server/services/results/retention.ts";

for (const [bucket, file] of Object.entries(lifecycleFiles())) {
  const path = resolve("infra/r2", `${bucket}.lifecycle.json`);
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`wrote ${path}`);
}
