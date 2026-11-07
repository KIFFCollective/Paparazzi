import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import { defineHandler } from "void";
import { requireCaller } from "../../server/auth.ts";
import { uploadsBucket } from "../../server/buckets.ts";
import { buildMcpServer } from "../../server/services/mcp.ts";

// POST /api/mcp   the MCP endpoint (Streamable HTTP, stateless; docs/SPEC.md 7).
// Same JWT gate as the HTTP API until M2 brings OAuth.
//
// The SDK's handler is web-standard (Request in, Response out) and keeps no state
// between requests, so a new one is built per request with the caller baked in.

const handle = defineHandler(requireCaller, async (c) => {
  const request = c.req.raw;
  const origin = new URL(request.url).origin;

  // The SDK asks fetch-native hosts to check Origin themselves. A request without an
  // Origin header (any non-browser client) passes; a browser page from another site
  // does not.
  const rejected = originValidationResponse(request, [new URL(origin).hostname]);
  if (rejected) return rejected;

  const context = { caller: c.get("caller"), origin, uploads: uploadsBucket(c.env.UPLOADS) };
  const handler = createMcpHandler(() => buildMcpServer(context));
  return handler.fetch(request);
});

export const POST = handle;
// Stateless serving answers GET and DELETE (session operations) with 405 itself.
export const GET = handle;
export const DELETE = handle;
