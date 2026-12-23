import type { ErrorCode } from "@volvel/manifest";
import type { ProblemIssue } from "../problem.js";

/**
 * An error that maps directly to an HTTP problem response. Its code is one of the
 * registered ones (`ERROR_CODES`): a new code is added there first, with what it means.
 */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly problemCode: ErrorCode;
  readonly issues: ProblemIssue[] | undefined;
  /** Headers the response carries, such as `retry-after`. */
  readonly headers: Record<string, string> | undefined;

  constructor(
    statusCode: number,
    problemCode: ErrorCode,
    detail: string,
    issues?: ProblemIssue[],
    headers?: Record<string, string>,
  ) {
    super(detail);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.problemCode = problemCode;
    this.issues = issues;
    this.headers = headers;
  }
}

/**
 * A refusal of the assistant's tool that also tells the model what to do about it (#641): the
 * detail is the person's words, shown on the chat's tool line; `guidance` goes only into the
 * tool's result for the model, which the tool line does not show. Elsewhere it is an `HttpError`.
 */
export class GuidedRefusal extends HttpError {
  readonly guidance: string;

  constructor(error: HttpError, guidance: string) {
    super(error.statusCode, error.problemCode, error.message, error.issues, error.headers);
    this.guidance = guidance;
  }
}

export const notFound = (what: string) => new HttpError(404, "not_found", `${what} was not found.`);
/**
 * A refusal for want of a permission. A member who is `suspended` in the tenant is told that
 * instead: another role would change nothing until they are resumed.
 */
export const forbidden = (permission: string, suspended = false) =>
  suspended
    ? new HttpError(
        403,
        "membership_suspended",
        "You are suspended in this tenant, so your roles here do not count. Ask an administrator of the tenant to resume you.",
      )
    : new HttpError(403, "forbidden", `This needs the ${permission} permission.`);
/** A 403 whose reason is a whole sentence, for what is not one permission's name. */
export const forbiddenBecause = (sentence: string) => new HttpError(403, "forbidden", sentence);
/**
 * Someone not signed in may not start a script or a flow: they could never read the run
 * back, nor follow it. A form of a page still starts them, for it needs no answer.
 */
export const guestStart = (what: "script" | "flow") =>
  new HttpError(
    403,
    "forbidden",
    `Sign in to start a ${what}. A run started by someone who is not signed in cannot be read back.`,
  );
export const unauthenticated = (detail = "Sign in or send an API key.") =>
  new HttpError(401, "unauthenticated", detail);
export const badRequest = (detail: string, issues?: ProblemIssue[]) =>
  new HttpError(400, issues ? "validation_failed" : "bad_request", detail, issues);
export const conflict = (detail: string) => new HttpError(409, "conflict", detail);

/** The database is busy: the request waited too long for a connection. Safe to try again. */
export const busy = (retryAfterSeconds = 2) =>
  new HttpError(503, "busy", "The database is busy. Try again in a moment.", undefined, {
    "retry-after": String(retryAfterSeconds),
  });

/** The database takes no writes for now: its disk is full, or it is in maintenance. */
export const readOnly = () =>
  new HttpError(
    503,
    "read_only",
    "The database is taking no changes for now: its disk may be full, or it is in maintenance. " +
      "Reading still works. Try again later.",
    undefined,
    { "retry-after": "30" },
  );
