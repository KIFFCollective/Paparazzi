import { defineHandler } from "void";
import { protectedResourceMetadata } from "../../server/edge/auth.ts";
import { errorResponse } from "../../server/edge/http.ts";
import { ApiError } from "../../server/services/data/errors.ts";

// GET /.well-known/oauth-protected-resource — the OAuth Protected Resource Metadata
// document (RFC 9728), the first thing an MCP client fetches to find the authorization
// server and the scopes to ask for (docs/research/auth-with-bouncer.md section 4,
// stage P2). The MCP spec wants this route or the WWW-Authenticate pointer, and
// /api/mcp's 401s carry the pointer, so a compliant client can use either.
//
// The resource is the whole app's origin (plan decision 10.3 A), so the document lives
// at the root well-known path — the one RFC 9728 section 3 derives from that resource
// identifier — not the /api/mcp path-insertion form. Public by design: it names the
// authorization server and the public scopes, never a caller. Token mode has no OAuth
// to describe and answers 404; a half-switched Bouncer env answers the gate's 503.

export const GET = defineHandler(() => {
  const document = protectedResourceMetadata();
  return document instanceof ApiError ? errorResponse(document) : Response.json(document);
});
