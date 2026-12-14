import { ApiError, type ErrorBody } from "../services/data/errors.ts";

// Small helpers shared by the route files. Routes stay thin: read the request, call a
// service, turn the result or the ApiError into a response.

/**
 * Turns an ApiError into its JSON response, optionally with a `WWW-Authenticate`
 * challenge (the MCP route's 401s and its `insufficient_scope` 403; RFC 6750 §3).
 * Anything else is a bug: rethrow it.
 */
export function errorResponse(error: unknown, challenge?: string | null): Response {
  if (error instanceof ApiError) {
    const body: ErrorBody = error.toBody();
    return challenge === undefined || challenge === null
      ? Response.json(body, { status: error.status })
      : Response.json(body, { status: error.status, headers: { "www-authenticate": challenge } });
  }
  throw error;
}

/** Parses a JSON body, answering a readable error instead of a bare 500. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ApiError("invalid_request", "The request body must be JSON.");
  }
}
