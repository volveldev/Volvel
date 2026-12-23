import { sql } from "@volvel/db";
import type { Trx } from "../audit.js";
import { HttpError } from "../errors.js";

/** How long a preview waits for a lock in the workspace it would change. */
const PREVIEW_LOCK_WAIT = "5s";

/**
 * A preview gives way to a deploy or a run that holds what it would change. Given to `mutate` as what
 * it does first: the transaction on the tenant's own database, opened later, waits as long (`within`).
 */
export const waitBriefly = (trx: Trx) =>
  sql`select set_config('lock_timeout', ${PREVIEW_LOCK_WAIT}, true)`.execute(trx);

/**
 * What a preview says of the error that ended it: what a deploy would refuse, or that something else
 * is changing `place` (lock_not_available). Nothing for any other error, which is the caller's.
 */
export function refusalOf(error: unknown, place: string) {
  if (error instanceof HttpError && error.statusCode < 500)
    return { code: error.problemCode, detail: error.message, errors: error.issues ?? [] };
  if ((error as { code?: unknown }).code === "55P03")
    return {
      code: "busy",
      detail: `Another change to ${place} is in progress. Check again in a moment.`,
      errors: [],
    };
  return null;
}
