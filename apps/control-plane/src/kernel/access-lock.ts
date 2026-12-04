import { sql } from "@volvel/db";
import type { Trx } from "./audit.js";

/**
 * A write that matters is judged by where its caller stands when it commits, not only when the
 * request came in (#327).
 *
 * A request is let in by `authorize` before its transaction starts. Someone else may take that
 * access away while it runs: without more, an admin who was just removed could still give a role,
 * set a secret or deploy. So a write whose caller was let in by one of the permissions below takes
 * the access lock of the place it acts in, and asks those permissions again inside its transaction
 * (`RequestContext`, through the one write path, `mutate`). A change to access takes the lock for
 * itself, and waits for the writes that hold it shared: either the write commits before the change,
 * or it waits, then sees the change and is refused, as one who never had the access is.
 *
 * Only these writes, not every one. Asked again, a permission costs two statements, about 1 ms on
 * a request of 7 to 14 ms, and it closes nothing without the lock, which would make every access
 * change wait for every write in the tenant. A row written or a run started in the same moment as
 * the change is no different from one written a moment before it. What is held here is what keeps
 * or widens power past the change: access itself, credentials, what runs and where, the settings
 * of the tenant and its workspaces.
 *
 * - `exclusive`: what changes who may do what.
 * - `shared`: credentials, settings, and what runs and where. A deploy, a promotion, a pull from
 *   the repository, a clone, an import or the removal of a workspace or tenant takes it alone only
 *   when it does change access: when roles or bindings defined in code are added, changed or
 *   removed, or bindings go with what is removed (`changingAccess`).
 * - `null`: everything else, which is not asked again. A test holds this list to every permission
 *   kind, so a new kind is put in one of the three when it is made.
 */
export type LockMode = "shared" | "exclusive";

export const HELD_AGAIN: Readonly<Record<string, LockMode | null>> = {
  // Who may do what.
  access: "exclusive",
  access_grant: "exclusive",
  binding: "exclusive",
  end_user: "exclusive",
  end_user_group: "exclusive",
  group: "exclusive",
  member: "exclusive",
  role: "exclusive",
  service_account: "exclusive",
  sso: "exclusive",
  // What runs and where: alone only when it brings roles or bindings (`changingAccess`).
  deployment: "shared",
  git: "shared",
  promotion: "shared",
  tenant: "shared",
  workspace: "shared",
  // Credentials, and the settings of the instance, the tenant and its workspaces.
  approval: "shared",
  assistant_settings: "shared",
  connection: "shared",
  data_source: "shared",
  domain: "shared",
  export: "shared",
  instance: "shared",
  portal: "shared",
  secret: "shared",
  worker: "shared",
  workspace_production: "shared",
  // Work done in the tenant, not asked again.
  app: null,
  assistant: null,
  audit: null,
  bundle: null,
  code: null,
  dashboard: null,
  data: null,
  data_all: null,
  doc: null,
  event: null,
  figures: null,
  file: null,
  flow: null,
  flow_run: null,
  interface: null,
  model_run: null,
  resource: null,
  run: null,
  script: null,
  sql: null,
  table: null,
  theme: null,
  trigger: null,
  variable: null,
};

/** How a write let in by `permission` holds the access lock, or nothing when it is not asked again. */
export function heldAgain(permission: string): LockMode | undefined {
  const [kind, verb] = permission.split(":");
  if (verb === "read") return undefined;
  return HELD_AGAIN[kind ?? ""] ?? undefined;
}

/** The place of the instance's own access: its operators and its bindings. */
export const INSTANCE_PLACE = "instance";

/** The one order places are locked in, tenants before the instance, so two writes never wait on each other. */
export const placeOrder = (a: string, b: string) =>
  a === INSTANCE_PLACE
    ? b === INSTANCE_PLACE
      ? 0
      : 1
    : b === INSTANCE_PLACE
      ? -1
      : a.localeCompare(b);

/** What each transaction holds, so that one that shared a lock does not ask for it alone after. */
const holding = new WeakMap<Trx, Map<string, LockMode>>();
/** The transactions of the write path, which `mutate` runs again when one needs a lock alone. */
const again = new WeakSet<Trx>();

/**
 * Said by a write that found, part way, that it changes access at `place` while it holds the lock
 * there shared or not at all. `mutate` rolls it back and runs it again, with the lock taken alone
 * first: taking it alone part way could wait on a write that waits on this one.
 */
export class AccessLockNeeded extends Error {
  constructor(readonly place: string) {
    super(`The change needs the access lock of ${place} alone. It is run again with it.`);
  }
}

/** Marks a transaction of the write path, which may be run again (`AccessLockNeeded`). */
export function mayRunAgain(trx: Trx) {
  again.add(trx);
}

/**
 * Takes the access lock of a tenant (its id) or of the instance (`INSTANCE_PLACE`) until the
 * transaction ends. Shared, it waits only for a change to access; alone, it waits for every write
 * that holds it. Asked first in a transaction, before anything else is locked.
 */
export async function lockAccess(trx: Trx, place: string, mode: LockMode): Promise<void> {
  const held = holding.get(trx) ?? new Map<string, LockMode>();
  holding.set(trx, held);
  const before = held.get(place);
  if (before === "exclusive" || before === mode) return;
  if (before === "shared") {
    // Two writes that each shared it and then both asked for it alone would wait for each other.
    if (again.has(trx)) throw new AccessLockNeeded(place);
    throw new Error(
      `A change to access at ${place} came inside a write that took its lock shared.`,
    );
  }
  await (mode === "exclusive"
    ? sql`select pg_advisory_xact_lock(hashtext('volvel:access'), hashtext(${place}))`
    : sql`select pg_advisory_xact_lock_shared(hashtext('volvel:access'), hashtext(${place}))`
  ).execute(trx);
  held.set(place, mode);
}

/**
 * Says that this transaction changes access at `place`: it must hold the lock there alone. In the
 * write path, one that does not yet is run again with it (`AccessLockNeeded`); elsewhere, the lock
 * is taken here, so call it before anything else is locked.
 */
export async function changingAccess(trx: Trx, place: string): Promise<void> {
  if (holding.get(trx)?.get(place) === "exclusive") return;
  if (again.has(trx)) throw new AccessLockNeeded(place);
  await lockAccess(trx, place, "exclusive");
}
