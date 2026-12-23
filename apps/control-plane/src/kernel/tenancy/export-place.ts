import { setTimeout as sleep } from "node:timers/promises";
import type { Session } from "@volvel/db";
import type { Kernel } from "../kernel.js";
import { KEEPALIVE } from "./clone-holds.js";

/** How often and how long a place is asked for: an export that has just ended still holds its own. */
const TRIES = 5;
const AGAIN_AFTER_MS = 100;

/**
 * Takes one of a tenant's `places` for an export, among all the replicas (#1413). Returns what
 * gives it back, or undefined when every place is taken.
 *
 * A place is an advisory lock. The connection that holds it is outside the pool, because an
 * export can take half an hour, and has nothing else to do. Postgres gives the place back when
 * the connection ends, so a replica that is gone holds none. An export whose connection was
 * lost goes on without its place.
 */
export async function takeTenantPlace(
  kernel: Kernel,
  tenantId: string,
  places: number,
): Promise<(() => void) | undefined> {
  const session = await kernel.openSession(() =>
    kernel.log.warn({ tenantId }, "an export goes on, but its place was lost with a connection"),
  );
  try {
    await session.query(`select ${KEEPALIVE}`);
    for (let attempt = 1; ; attempt++) {
      if (await lockOne(session, tenantId, places)) return () => session.close();
      if (attempt === TRIES) break;
      await sleep(AGAIN_AFTER_MS);
    }
  } catch (error) {
    session.close();
    throw error;
  }
  session.close();
  return undefined;
}

async function lockOne(session: Session, tenantId: string, places: number): Promise<boolean> {
  for (let place = 1; place <= places; place++) {
    const [row] = await session.query(
      "select pg_try_advisory_lock(hashtextextended($1, 0)) as taken",
      [`tenant-export:${tenantId}:${place}`],
    );
    if (row?.taken === true) return true;
  }
  return false;
}
