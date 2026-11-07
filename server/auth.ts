import { verify } from "hono/jwt";
import { defineMiddleware } from "void";
import { env } from "void/env";
import { ApiError } from "./services/errors.ts";
import { errorResponse } from "./http.ts";

// The M1 gate (DECISIONS 2026-11-06): every API route except health and formats needs
// an HS256 JWT signed with JWT_SECRET, carrying `sub` (who is calling) and `exp` (when
// the token stops working). Tokens are made with scripts/mint-token.ts.
//
// `sub` is stored as the owner of uploads and jobs. M2 replaces this gate with API keys
// and OAuth, and adds ownership checks.

declare module "void" {
  interface CloudContextVariables {
    /** The `sub` claim of the caller's token. */
    caller: string;
  }
}

export const requireCaller = defineMiddleware(async (c, next) => {
  const checked = await checkToken(c.req.header("authorization"));
  if (checked instanceof ApiError) {
    return errorResponse(checked);
  }
  c.set("caller", checked);
  await next();
});

/** Returns the caller (`sub`) of a valid token, or the ApiError explaining the refusal. */
async function checkToken(header: string | undefined): Promise<string | ApiError> {
  const secret = env.JWT_SECRET;
  if (!secret) return new ApiError("not_configured", "API authentication is not configured.");

  const value = header ?? "";
  const token = value.startsWith("Bearer ") ? value.slice("Bearer ".length).trim() : "";
  if (!token) return new ApiError("unauthorized", "Send a token: Authorization: Bearer <token>.");

  let payload;
  try {
    // Checks the signature (Web Crypto, constant time), the algorithm, and `exp`/`nbf`
    // when present. Never log the token or the error's token field.
    payload = await verify(token, secret, "HS256");
  } catch {
    return new ApiError("unauthorized", "The token is invalid or has expired.");
  }

  // hono/jwt only checks `exp` if the token has one, so require it here.
  if (typeof payload.exp !== "number") {
    return new ApiError("unauthorized", "The token must have an expiry (exp).");
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    return new ApiError("unauthorized", "The token must name its caller (sub).");
  }
  return payload.sub;
}
