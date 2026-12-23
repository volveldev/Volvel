/**
 * The check of a request converts types: "5" is taken as 5. For a field that is "a value or null"
 * it also makes null of a 0, "" or false that is not a value of the field, and null clears the
 * field (#1411). So a cap of 0 took the cap away, and an empty key, as a script sends when its
 * variable is not set, removed the saved one. Such a request is refused, for every route.
 */
import type { FastifyRequest } from "fastify";
import { badRequest } from "./errors.js";

interface Empty {
  in: Record<string, unknown>;
  key: string;
  path: string;
  sent: unknown;
}

const isEmpty = (value: unknown) => value === 0 || value === "" || value === false;

/** Whether a body's schema has null in it, by schema. Most have not, and their bodies are not read. */
const known = new WeakMap<object, boolean>();
function takesNull(schema: unknown): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  let takes = known.get(schema);
  if (takes === undefined) {
    takes = JSON.stringify(schema).includes('"null"');
    known.set(schema, takes);
  }
  return takes;
}

/** Every 0, "" and false in a body, with where it is. */
function emptyIn(body: unknown): Empty[] {
  const found: Empty[] = [];
  const left: { value: unknown; path: string }[] = [{ value: body, path: "/body" }];
  for (let next = left.pop(); next; next = left.pop()) {
    const { value, path } = next;
    if (typeof value !== "object" || value === null || Buffer.isBuffer(value)) continue;
    const holder = value as Record<string, unknown>;
    for (const [key, sent] of Object.entries(holder)) {
      const at = `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      if (isEmpty(sent)) found.push({ in: holder, key, path: at, sent });
      else if (typeof sent === "object") left.push({ value: sent, path: at });
    }
  }
  return found;
}

const sentEmpty = new WeakMap<FastifyRequest, Empty[]>();

/** Before the check, which changes the body in its place. */
export function noteEmptyValues(request: FastifyRequest): void {
  if (!takesNull(request.routeOptions.schema?.body)) return;
  const found = emptyIn(request.body);
  if (found.length > 0) sentEmpty.set(request, found);
}

/** After the check: refuses a body in which a value that was sent is null now. */
export function refuseEmptiedValues(request: FastifyRequest): void {
  const emptied = sentEmpty.get(request)?.filter((one) => one.in[one.key] === null);
  if (!emptied || emptied.length === 0) return;
  throw badRequest(
    "The request body is not valid.",
    emptied.map(({ path, sent }) => ({
      path,
      message: `${JSON.stringify(sent)} is not a value that this field takes. To clear the field, send null.`,
    })),
  );
}
