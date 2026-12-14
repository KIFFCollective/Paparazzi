import { defineHandler } from "void";
import { env } from "void/env";
import { PROBES, isProbe, tokensMatch } from "../../../server/services/probes/probe-checks.ts";
import { runProbe } from "../../../server/services/probes/probes.ts";

// Probe route for checks on a deployed container (DECISIONS 2026-11-06). Built in M0 and
// kept as a regression check while features are added. Remove it, with probes.ts,
// probe-checks.ts and M0_PROBE_TOKEN, once it stops being useful.
//
// POST /api/m0/probe?test=cpuinfo|coldstart|bigwrite
// Header: Authorization: Bearer <M0_PROBE_TOKEN>
//
// Answers 404 when the token is not configured, so the route is invisible by default.

export const POST = defineHandler(async (c) => {
  const expected = env.M0_PROBE_TOKEN;
  if (!expected) {
    return c.json({ error: "Not found." }, 404);
  }
  const header = c.req.header("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!tokensMatch(given, expected)) {
    return c.json({ error: "Unauthorized." }, 401);
  }

  const test = c.req.query("test") ?? "";
  if (!isProbe(test)) {
    return c.json({ error: `test must be one of ${PROBES.join(", ")}.` }, 400);
  }
  return c.json({ test, result: await runProbe(test) });
});
