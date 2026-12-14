import type { z } from "zod";

// One error shape for HTTP and MCP (docs/SPEC.md 7, DECISIONS 2026-11-06). Services throw
// ApiError; routes turn it into JSON with server/edge/http.ts, and the MCP tools (mcp/tools.ts) return
// the same object. Each issue names the field, says what is wrong and, where there is a
// fixed set of answers, lists them, so an agent can correct its request.

export type ErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "unsupported_input"
  | "not_configured"
  | "auth_unavailable";

export type Issue = {
  /** Dotted field path, for example `outputs.0.format`. Empty for the whole request. */
  path: string;
  message: string;
  allowed?: readonly string[];
};

export type ErrorBody = {
  error: { code: ErrorCode; message: string; issues: Issue[] };
};

const STATUS: Record<ErrorCode, number> = {
  invalid_request: 400,
  unauthorized: 401,
  // A valid caller that may not do this one thing (docs/research/auth-with-bouncer.md
  // section 3). Unlike unauthorized, re-sending the same credential never helps.
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unsupported_input: 422,
  not_configured: 503,
  // Bouncer could not be reached or answered badly. Fail closed: never access.
  auth_unavailable: 503,
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly issues: Issue[];
  readonly status: number;

  constructor(code: ErrorCode, message: string, issues: Issue[] = []) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.issues = issues;
    this.status = STATUS[code];
  }

  toBody(): ErrorBody {
    return { error: { code: this.code, message: this.message, issues: this.issues } };
  }
}

/** A single-field validation error, for business rules zod cannot see. */
export function invalidField(path: string, message: string, allowed?: readonly string[]): ApiError {
  return new ApiError("invalid_request", message, [{ path, message, allowed }]);
}

/** Turns a zod failure into our shape, keeping zod's list of allowed values. */
export function fromZodError(error: z.ZodError): ApiError {
  const issues = error.issues.map((issue): Issue => {
    const path = issue.path.map(String).join(".");
    const allowed =
      issue.code === "invalid_value"
        ? issue.values.map(String)
        : allowedFromParams(issue.code === "custom" ? issue.params : undefined);
    return allowed ? { path, message: issue.message, allowed } : { path, message: issue.message };
  });
  const first = issues[0];
  const summary = first
    ? `${first.path ? `${first.path}: ` : ""}${first.message}`
    : "The request is not valid.";
  return new ApiError("invalid_request", summary, issues);
}

/** Custom zod checks in options.ts pass their allowed values in `params.allowed`. */
function allowedFromParams(params: Record<string, unknown> | undefined): string[] | undefined {
  const allowed = params?.allowed;
  return Array.isArray(allowed) ? allowed.map(String) : undefined;
}
