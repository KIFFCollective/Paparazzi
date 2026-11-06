import { defineHandler } from "void";
import { queues } from "void/queues";
import { uploadsBucket } from "../../../server/buckets.ts";
import { createJob, getJob } from "../../../server/services/jobs.ts";
import { runJob } from "../../../server/services/run-job.ts";
import { isPreset, type Quality } from "../../../server/services/steps.ts";

// Development only (`.dev.ts`): the M0 test bench for the converter image.
//
// POST /api/dev/convert?preset=png-bc7-dds&quality=normal&mode=sync
// Body: the raw input file.
//
// mode=sync runs the job inside this request and returns timings.
// mode=queue sends it through the queue; poll GET /api/dev/convert?id=<jobId>.
//
// Uploads here take the whole body in one request, which is fine for local test files.
// Real uploads use multipart (SPEC 7.1, milestone M1).

const QUALITIES: readonly Quality[] = ["fast", "normal", "high"];

export const POST = defineHandler(async (c) => {
  const preset = c.req.query("preset") ?? "";
  const quality = (c.req.query("quality") ?? "normal") as Quality;
  const mode = c.req.query("mode") ?? "sync";
  if (!isPreset(preset)) {
    return c.json({ error: `Unknown preset "${preset}".` }, 400);
  }
  if (!QUALITIES.includes(quality)) {
    return c.json({ error: `quality must be one of ${QUALITIES.join(", ")}.` }, 400);
  }

  const body = await c.req.arrayBuffer();
  if (body.byteLength === 0) {
    return c.json({ error: "Send the input file as the request body." }, 400);
  }

  // M0 placeholder IDs (UUID v4); UUID v7 is an M1 decision (docs/TODO.md).
  const jobId = crypto.randomUUID();
  const inputKey = `uploads/${jobId}/input`;
  await uploadsBucket(c.env.UPLOADS).put(inputKey, body);
  await createJob(jobId, preset, inputKey);

  const message = { jobId, preset, quality };
  if (mode === "queue") {
    await queues.jobs.send(message);
    return c.json({ jobId, status: "queued" }, 202);
  }

  const result = await runJob(message, inputKey, {
    UPLOADS: c.env.UPLOADS,
    OUTPUTS: c.env.OUTPUTS,
  });
  const job = await getJob(jobId);
  return c.json({
    jobId,
    preset,
    quality,
    inputBytes: body.byteLength,
    result,
    steps: job?.steps ? JSON.parse(job.steps) : [],
  });
});

export const GET = defineHandler(async (c) => {
  const id = c.req.query("id");
  if (!id) {
    return c.json({ error: "Pass ?id=<jobId>." }, 400);
  }
  const job = await getJob(id);
  return job
    ? c.json({ ...job, steps: job.steps ? JSON.parse(job.steps) : [] })
    : c.json({ error: "No such job." }, 404);
});
