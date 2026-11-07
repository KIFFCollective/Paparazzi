import { ApiError, type ErrorBody } from "./services/errors.ts";

// Small helpers shared by the route files. Routes stay thin: read the request, call a
// service, turn the result or the ApiError into a response.

/** Turns an ApiError into its JSON response. Anything else is a bug: rethrow it. */
export function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    const body: ErrorBody = error.toBody();
    return Response.json(body, { status: error.status });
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
