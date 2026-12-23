/**
 * The check of a request converts types: "5" is taken as 5. Two of its conversions change what was
 * asked for, and such a request is refused:
 *
 * - For a field that is "a value or null" it makes null of a 0, "" or false that is not a value of
 *   the field, and null clears the field (#1411). So a cap of 0 took the cap away, and an empty key,
 *   as a script sends when its variable is not set, removed the saved one.
 * - For a field that does not take null it makes false, 0 or "" of a null (#1423).
 *
 * The first is for every route. The second is not for the routes of workers: a worker sends null
 * for a number that it could not work out, as JSON has no NaN, and a report of a run that is refused
 * is worse than a 0 in it.
 */
import type { FastifyRequest } from "fastify";
import { badRequest } from "./errors.js";

interface Noted {
  in: Record<string, unknown>;
  key: string;
  path: string;
  sent: unknown;
}

const isEmpty = (value: unknown) => value === 0 || value === "" || value === false;
/** An object or a list out of JSON. A body can also be bytes, or the stream of an upload. */
const isJson = (value: unknown) =>
  Array.isArray(value) ||
  (typeof value === "object" &&
    value !== null &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)));
const isWorkers = (request: FastifyRequest) =>
  /^\/api\/v1\/worker(-host)?\//.test(request.routeOptions.url ?? "");

/** Whether a body's schema has null in it, by schema. */
const known = new WeakMap<object, boolean>();
function takesNull(schema: object): boolean {
  let takes = known.get(schema);
  if (takes === undefined) {
    takes = JSON.stringify(schema).includes('"null"');
    known.set(schema, takes);
  }
  return takes;
}

/** Every value in a body that the check could change so, with where it is. */
function noted(body: unknown, wanted: (value: unknown) => boolean): Noted[] {
  const found: Noted[] = [];
  const left: { value: unknown; path: string }[] = [{ value: body, path: "/body" }];
  for (let next = left.pop(); next; next = left.pop()) {
    const { value, path } = next;
    if (!isJson(value)) continue;
    const holder = value as Record<string, unknown>;
    for (const [key, sent] of Object.entries(holder)) {
      const wants = wanted(sent);
      if (!wants && (typeof sent !== "object" || sent === null)) continue;
      const at = `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      if (wants) found.push({ in: holder, key, path: at, sent });
      else left.push({ value: sent, path: at });
    }
  }
  return found;
}

const beforeCheck = new WeakMap<FastifyRequest, Noted[]>();

/** Before the check, which changes the body in its place. */
export function noteEmptyValues(request: FastifyRequest): void {
  const schema = request.routeOptions.schema?.body;
  if (typeof schema !== "object" || schema === null) return;
  const empties = takesNull(schema);
  const nulls = !isWorkers(request);
  if (!empties && !nulls) return;
  const found = noted(
    request.body,
    (value) => (empties && isEmpty(value)) || (nulls && value === null),
  );
  if (found.length > 0) beforeCheck.set(request, found);
}

/** After the check: refuses a body in which null became a value, or a value became null. */
export function refuseEmptiedValues(request: FastifyRequest): void {
  const changed = beforeCheck.get(request)?.filter((one) => {
    const now = one.in[one.key];
    // A field that the route does not know can be gone.
    return one.sent === null ? now !== null && now !== undefined : now === null;
  });
  if (!changed || changed.length === 0) return;
  throw badRequest(
    "The request body is not valid.",
    changed.map(({ path, sent }) => ({
      path,
      message:
        sent === null
          ? "This field does not take null. Send a value, or leave the field out if it is optional."
          : `${JSON.stringify(sent)} is not a value that this field takes. To clear the field, send null.`,
    })),
  );
}
