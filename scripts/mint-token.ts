// Mints an HS256 API token for the M1 gate (server/edge/auth.ts, DECISIONS 2026-11-06).
// Manual script. The secret comes from the environment, never from the command line,
// so it stays out of shell history:
//
//   node --env-file=.env scripts/mint-token.ts <caller> [days]
//
// <caller> becomes the token's `sub` and is stored as the owner of everything the
// token creates. [days] is how long the token works (default 30, at most 365).
// The token is printed to stdout and nothing else is: treat the output as a secret.

import { sign } from "hono/jwt";

const MAX_DAYS = 365;

const caller = process.argv[2];
const days = Number(process.argv[3] ?? "30");
const secret = process.env.JWT_SECRET;

if (!caller) {
  console.error("Usage: node --env-file=.env scripts/mint-token.ts <caller> [days]");
  process.exit(1);
}
if (!Number.isFinite(days) || days <= 0 || days > MAX_DAYS) {
  console.error(`days must be between 1 and ${MAX_DAYS}.`);
  process.exit(1);
}
if (!secret || secret.length < 32) {
  console.error("JWT_SECRET must be set in the environment, at least 32 characters.");
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);
const token = await sign(
  { sub: caller, iat: now, exp: now + Math.round(days * 86400) },
  secret,
  "HS256",
);
console.log(token);
