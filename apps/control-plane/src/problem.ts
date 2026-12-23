import { STATUS_CODES } from "node:http";
import { isPoolTimeout } from "@volvel/db";
import type { ErrorCode } from "@volvel/manifest";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { type Static, Type } from "typebox";
import { EgressRefused } from "./kernel/egress.js";
import { busy, HttpError, readOnly } from "./kernel/errors.js";
import { oddBodyText } from "./kernel/request-text.js";

/**
 * One thing a refusal names: a path and a sentence. A flow's type error also says, as fields, which
 * flow, step and field, where in the expression, and the checker's sentence without the position,
 * so a reader need not take them from the text.
 */
export const ProblemIssue = Type.Object({
  path: Type.String(),
  message: Type.String(),
  flow: Type.Optional(Type.String()),
  node: Type.Optional(Type.String()),
  field: Type.Optional(Type.String()),
  range: Type.Optional(Type.Object({ start: Type.Integer(), end: Type.Integer() })),
  sentence: Type.Optional(Type.String()),
  model: Type.Optional(
    Type.String({ description: "For a problem with a model: the model's path." }),
  ),
  line: Type.Optional(
    Type.Integer({
      description: "For a problem in a model's SQL: the line of the SQL it is on, from 1.",
    }),
  ),
  column: Type.Optional(
    Type.Integer({ description: "For a problem in a model's SQL: the column, from 1." }),
  ),
  verbatim: Type.Optional(
    Type.Boolean({
      description:
        "For a problem in a model's SQL: the message quotes the SQL, or is Postgres's own words. Show it as text, not as Markdown.",
    }),
  ),
});
export type ProblemIssue = Static<typeof ProblemIssue>;

/** RFC 9457 problem details, plus a stable code and the request ID. */
export const Problem = Type.Object(
  {
    type: Type.String(),
    title: Type.String(),
    status: Type.Integer(),
    detail: Type.Optional(Type.String()),
    instance: Type.Optional(Type.String()),
    code: Type.String({ description: "Stable machine-readable error code." }),
    requestId: Type.String(),
    errors: Type.Optional(
      Type.Array(ProblemIssue, {
        description: "Present on validation errors.",
      }),
    ),
  },
  { $id: "Problem", title: "Problem" },
);
export type Problem = Static<typeof Problem>;

const CODES: Record<number, ErrorCode> = {
  400: "bad_request",
  401: "unauthenticated",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
  429: "rate_limited",
  500: "internal_error",
  503: "unavailable",
};

/** Addresses whose last part is a credential: whoever has it may act. */
const SECRET_PATHS =
  /\/(hooks|member-password-links|approval-links|approve|reset-password)\/+[^/?]+/g;

/** A form's address ends in its token (`vxf_...`), at the portal of any tenant. */
const SECRET_FORM_PATHS = /\/forms\/+vxf_[^/?]+/g;

/**
 * A request's path as it may be said back or written down. Some addresses hold a secret
 * (a webhook's token, a link's token), and neither an error body, a trace nor a log line
 * may carry it.
 */
export function publicPath(request: { url: string }): string {
  // The router reads "/%6Dember-password-links/<token>" as the route it names, so the path is
  // masked as the router reads it. Only plain characters are decoded (a malformed escape or a
  // multi-byte one is left as it is), which cannot throw; and what is logged is the decoded form.
  const decoded = (request.url.split("?")[0] as string).replace(/%([0-7][0-9a-fA-F])/g, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return decoded.replace(SECRET_PATHS, "/$1/:token").replace(SECRET_FORM_PATHS, "/forms/:token");
}

export function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  status: number,
  fields: Partial<Pick<Problem, "detail" | "errors">> & {
    code?: ErrorCode;
    /**
     * A code that is not the platform's own, passed on as it was given: the
     * sign-in library's, for a sign-in that failed. The only one there is.
     */
    passedOn?: string;
  } = {},
) {
  const problem: Problem = {
    type: "about:blank",
    title: STATUS_CODES[status] ?? "Error",
    status,
    code:
      fields.code ??
      fields.passedOn ??
      CODES[status] ??
      (status >= 500 ? "internal_error" : "bad_request"),
    ...(fields.detail ? { detail: fields.detail } : {}),
    instance: publicPath(request),
    requestId: request.id,
    ...(fields.errors ? { errors: fields.errors } : {}),
  };
  return reply.code(status).type("application/problem+json").send(JSON.stringify(problem));
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
  return sendProblem(request, reply, 404, {
    detail: `No route matches ${request.method} ${publicPath(request)}.`,
  });
}

/** Postgres error codes that are the caller's doing, not ours. */
const DATABASE_ERRORS: Record<string, [number, ErrorCode, string]> = {
  "23505": [409, "conflict", "That already exists."],
  "23503": [
    409,
    "conflict",
    "It refers to something that does not exist, or is still referred to.",
  ],
  "23514": [400, "bad_request", "A value is not allowed."],
  "22P02": [400, "bad_request", "A value is malformed."],
};

/** What the database said, in words for whoever asked. Undefined for an error of another kind. */
export function databaseRefusal(error: unknown): HttpError | undefined {
  // The database too busy to hand out a connection, or taking no writes: said as such,
  // with when to try again, never as the server's own failure.
  if (isPoolTimeout(error)) return busy();
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "25006") return readOnly();
  if (code === "57014") return busy(5);
  const known = typeof code === "string" ? DATABASE_ERRORS[code] : undefined;
  return known ? new HttpError(...known) : undefined;
}

export function errorHandler(
  error: FastifyError | HttpError,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  // A destination a tenant gave that the egress guard refused: the tenant's to change.
  if (error instanceof EgressRefused) {
    // The address a name resolved to is for the log, not for the tenant.
    request.log.info({ host: error.host, address: error.address }, "egress refused");
    return sendProblem(request, reply, 400, { code: "egress_refused", detail: error.message });
  }
  // Text of the body that the database refused is named first: it is more than "malformed".
  const refusal = oddBodyText(error, request) ?? databaseRefusal(error);
  if (refusal) return errorHandler(refusal, request, reply);
  if (error instanceof HttpError) {
    if (error.headers) reply.headers(error.headers);
    return sendProblem(request, reply, error.statusCode, {
      code: error.problemCode,
      detail: error.message,
      ...(error.issues ? { errors: error.issues } : {}),
    });
  }
  if (error.validation) {
    const where = error.validationContext ?? "body";
    return sendProblem(request, reply, 400, {
      code: "validation_failed",
      detail: `The request ${where} is not valid.`,
      errors: error.validation.map((issue) => ({
        path: `/${where}${issue.instancePath}`,
        message: issue.message ?? "is invalid",
      })),
    });
  }
  const status = error.statusCode ?? 500;
  if (status >= 500) {
    request.log.error({ err: error }, "request failed");
    // Internal details stay in the log.
    return sendProblem(request, reply, 500);
  }
  return sendProblem(request, reply, status, { detail: error.message });
}
