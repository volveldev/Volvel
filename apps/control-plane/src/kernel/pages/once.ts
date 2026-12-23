import { createHash } from "node:crypto";
import type { Principal } from "../audit.js";
import type { ActRequest } from "./act.js";
import type { LocatedPage } from "./locate.js";

/** A version 7 UUID in small letters: its first 48 bits are the time in milliseconds. */
export const PRESS_KEY = "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";

/** How far a key's time may be from the server's for a row to take it. */
const DAY_MS = 24 * 60 * 60_000;

/** What one press of an action makes, named the same when the same press is sent again (#1375). */
export interface Press {
  /**
   * The ID of the row that a step makes in a round. Nothing when the key's time is more than a day
   * away: rows are in the order of their IDs, and a wrong clock must not put this one far off.
   */
  row(round: number, step: number): string | undefined;
  /** The key that a script or a flow is started under. */
  start(round: number, step: number): string;
}

/**
 * The press that a request's key names. Everything that makes it this person's press, of this
 * action, with this content, is in the hash: a key that someone else sends, or that is sent with
 * other values, names another press. Nothing for a caller with no ID of their own, since two
 * visitors could not be told apart.
 */
export function pressOf(
  principal: Principal,
  located: LocatedPage,
  request: ActRequest,
): Press | undefined {
  const key = request.idempotencyKey;
  if (key === undefined || !principal.id) return undefined;
  const named = JSON.stringify([
    located.at.tenantId,
    located.at.workspaceId,
    principal.type,
    principal.id,
    located.surface,
    located.app,
    located.path,
    located.page?.id ?? null,
    request.widget,
    request.at,
    request.records ?? null,
    request.inputs ?? null,
    key,
  ]);
  const hash = (round: number, step: number) =>
    createHash("sha256").update(`${named}\n${round}:${step}`).digest("hex");
  const time = key.replaceAll("-", "").slice(0, 12);
  const near = Math.abs(Number.parseInt(time, 16) - Date.now()) < DAY_MS;
  return {
    row(round, step) {
      if (!near) return undefined;
      const rest = hash(round, step);
      const variant = ((Number.parseInt(rest[3] as string, 16) & 0x3) | 0x8).toString(16);
      return `${time.slice(0, 8)}-${time.slice(8)}-7${rest.slice(0, 3)}-${variant}${rest.slice(4, 7)}-${rest.slice(7, 19)}`;
    },
    // `page` stands where a caller's own keys have their ID, so none of theirs is one of these.
    start: (round, step) => `api:page:${hash(round, step)}`,
  };
}
