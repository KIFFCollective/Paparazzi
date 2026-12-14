import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import { defineHandler } from "void";
import { env } from "void/env";
import { requireMcpCaller } from "../../server/edge/auth.ts";
import { outputsBucket, uploadsBucket } from "../../server/edge/buckets.ts";
import { usableLinkSecret } from "../../server/services/results/links.ts";
import { buildMcpServer } from "../../server/mcp/tools.ts";

// POST /api/mcp   the MCP endpoint (Streamable HTTP, stateless; docs/SPEC.md 7).
//
// The gate is the MCP face of server/edge/auth.ts (stage P2): the same authentication as
// the HTTP API plus the OAuth signals MCP clients read — a Bearer challenge on every
// 401 pointing at /.well-known/oauth-protected-resource and naming the scopes, and a
// 403 error="insufficient_scope" for a caller holding none of Paparazzi's permissions.
// The tools still check their own permission, so a read-only key calls the read tools.
//
// The SDK's handler is web-standard (Request in, Response out) and keeps no state
// between requests, so a new one is built per request with the caller baked in.

const handle = defineHandler(requireMcpCaller(), async (c) => {
  const request = c.req.raw;
  const origin = new URL(request.url).origin;

  // The SDK asks fetch-native hosts to check Origin themselves. A request without an
  // Origin header (any non-browser client) passes; a browser page from another site
  // does not.
  const rejected = originValidationResponse(request, [new URL(origin).hostname]);
  if (rejected) return rejected;

  const context = {
    caller: c.get("caller"),
    authMode: c.get("authMode"),
    principal: c.get("principal"),
    origin,
    linkSecret: usableLinkSecret(env.LINK_SIGNING_SECRET),
    uploads: uploadsBucket(c.env.UPLOADS),
    // Looked up only when get_preview runs, so other tools do not depend on it.
    outputs: () => outputsBucket(c.env.OUTPUTS),
    images: (c.env as { IMAGES?: unknown }).IMAGES,
  };
  const handler = createMcpHandler(() => buildMcpServer(context));
  return handler.fetch(request);
});

export const POST = handle;
// Stateless serving answers GET and DELETE (session operations) with 405 itself.
export const GET = handle;
export const DELETE = handle;
