/**
 * Text in a request that the database cannot hold is the caller's to change: a 400 that says
 * where, never a 500.
 *
 * - A query or path parameter is looked at before every route of the API (`refuseOddParameters`).
 *   None can mean anything with a NUL in it.
 * - A body is looked at once Postgres has refused the text (`oddBodyText`), and not before: what a
 *   worker reports is cleaned and kept, and a password or a secret's value may hold any character.
 */
import { ODD_TEXT } from "@volvel/manifest";
import type { FastifyRequest } from "fastify";
import { badRequest, type HttpError } from "./errors.js";
import { unstorable } from "./storable.js";

const refusal = (path: string, what: string) =>
  badRequest(
    `${what} has a character that Volvel cannot use: a null character, or half of a character. Remove it and send again.`,
    [{ path, message: ODD_TEXT }],
  );

export function refuseOddParameters(request: FastifyRequest): void {
  const query = unstorable(request.query);
  if (query) throw refusal(`/querystring/${query}`, `The query parameter "${query}"`);
  const param = unstorable(request.params);
  if (param) throw refusal(`/params/${param}`, `The "${param}" part of the address`);
}

/** What Postgres answers for a NUL in text, a NUL in JSON, and half of a character in JSON. */
const REFUSED_TEXT = new Set(["22021", "22P05", "22P02"]);

/** The refusal to answer with when the database refused text of the request's body. */
export function oddBodyText(error: unknown, request: FastifyRequest): HttpError | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !REFUSED_TEXT.has(code)) return undefined;
  return oddBody(request);
}

/** The refusal for a body with such text, for a failure that does not say what refused it. */
export function oddBody(request: FastifyRequest): HttpError | undefined {
  if (Buffer.isBuffer(request.body)) return undefined;
  const at = unstorable(request.body);
  return at ? refusal(`/body/${at}`, `The body, at "${at}",`) : undefined;
}
