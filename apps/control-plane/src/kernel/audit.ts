import { type Kysely, newId, type PlatformSchema, sql, type Transaction } from "@volvel/db";

import type { AuditAction } from "@volvel/manifest";
import {
  AccessLockNeeded,
  type LockMode,
  lockAccess,
  mayRunAgain,
  placeOrder,
} from "./access-lock.js";
import { commitDataTransactions, rollbackDataTransactions } from "./data/stores.js";
import type { HttpError } from "./errors.js";

export type Db = Kysely<PlatformSchema>;
export type Trx = Transaction<PlatformSchema>;

export interface Principal {
  type: "member" | "service_account" | "end_user" | "anonymous" | "system";
  id: string | null;
  /** The tenant a service account or an end user belongs to. */
  tenantId?: string;
  /**
   * Set when a member is signed in to one tenant's apps, on an address other than
   * the instance's own. Such a sign-in reaches that tenant only, and only what apps use.
   */
  appTenantId?: string;
  /** The app sign-in this request came with, when it came with one. */
  appSessionId?: string;
  /** Whether the caller was recognized by a cookie, which a browser sends by itself. */
  viaCookie?: boolean;
  /** A member's session at the console's address, when the caller came with one. */
  memberSessionId?: string;
  /** Whether the caller is a page of an app written as code, acting with its app token. */
  appToken?: boolean;
  apiKeyId?: string;
  name?: string;
  email?: string;
}

export const ANONYMOUS: Principal = { type: "anonymous", id: null };
export const SYSTEM: Principal = { type: "system", id: null };

/** Who is acting, and from where. */
export interface Actor {
  principal: Principal;
  accessGrantId?: string | undefined;
  ipAddress?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
  /**
   * Asks again, inside a write's transaction, what let the request in, under the access lock
   * (`access-lock.ts`, #327). Set by the request's context; `mutate` calls it first. `alone` are
   * the places whose lock the write takes alone, because it changes access there.
   */
  again?: ((trx: Trx, alone: ReadonlySet<string>) => Promise<void>) | undefined;
  /**
   * The refusal, when the key or the session the request came with has ended, or the account
   * behind it was turned off (#346, #347). It holds what it reads until the transaction ends, so
   * that what would end the caller waits for the commit. Set by the request's context; `mutate`
   * asks it last, or first and `alone` for a change that itself ends its caller.
   */
  ended?: ((trx: Trx, mode: LockMode) => Promise<HttpError | undefined>) | undefined;
}

/** Said when a write is about to commit and its caller has ended: by someone else, or by the write. */
class CallerEnded extends Error {}

export interface AuditInput {
  /** One of `AUDIT_ACTIONS` (@volvel/manifest): what is not listed cannot be written. */
  action: AuditAction;
  targetType: string;
  targetId?: string | null;
  tenantId?: string | null;
  workspaceId?: string | null;
  /** Never put a secret value, password or key in here. */
  details?: Record<string, unknown>;
}

export type Audit = (input: AuditInput) => Promise<void>;

/**
 * An actor with no row to look a name up in (the system, acting for an identity provider)
 * is kept by name in the entry, as `actorName`, so the log can say who it was.
 */
function namedActor(actor: Actor, details: Record<string, unknown> = {}) {
  const { type, name } = actor.principal;
  return name && (type === "system" || type === "anonymous")
    ? { ...details, actorName: name }
    : details;
}

export async function writeAudit(db: Db | Trx, actor: Actor, input: AuditInput): Promise<void> {
  await db
    .insertInto("audit_entry")
    .values({
      id: newId(),
      tenant_id: input.tenantId ?? null,
      workspace_id: input.workspaceId ?? null,
      actor_type: actor.principal.type,
      actor_id: actor.principal.id,
      api_key_id: actor.principal.apiKeyId ?? null,
      access_grant_id: actor.accessGrantId ?? null,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId ?? null,
      details: JSON.stringify(namedActor(actor, input.details)),
      ip_address: actor.ipAddress ?? null,
      user_agent: actor.userAgent ?? null,
      request_id: actor.requestId ?? null,
    })
    .execute();
}

/**
 * The one write path. Runs a change and its audit entries in one transaction:
 * if either fails, both roll back. A change that records no audit entry is
 * refused.
 */
export async function mutate<T>(
  db: Db,
  actor: Actor,
  change: (trx: Trx, audit: Audit) => Promise<T>,
): Promise<T> {
  // The places this change takes the access lock of alone: found when a first run says it
  // changes access there (`AccessLockNeeded`), and then taken before anything else is locked.
  const alone = new Set<string>();
  // Whether the caller had ended when a first run was about to commit. The write may have done
  // that itself: someone leaves their last tenant, a service account revokes its own key. Run
  // again, the caller is asked first: one that someone else ended is refused, and one that still
  // stands may end itself.
  let callerFirst = false;
  for (;;) {
    try {
      return await transact(db, async (trx) => {
        mayRunAgain(trx);
        // Who is changing things, for what the database stamps by itself, such as when
        // and by whom a credential was set. It lasts for this transaction only.
        await sql`select set_config('vx.actor_type', ${actor.principal.type}, true),
          set_config('vx.actor_id', ${actor.principal.id ?? ""}, true)`.execute(trx);
        // Whoever lost the access that let them in while this waited changes nothing.
        if (actor.again) await actor.again(trx, alone);
        else
          for (const place of [...alone].sort(placeOrder))
            await lockAccess(trx, place, "exclusive");
        if (callerFirst) {
          const refusal = await actor.ended?.(trx, "exclusive");
          if (refusal) throw refusal;
        }
        let entries = 0;
        const result = await change(trx, async (input) => {
          await writeAudit(trx, actor, input);
          entries += 1;
        });
        if (entries === 0) {
          throw new Error("A change must record at least one audit entry.");
        }
        // Last, so that signing out or revoking a key waits for the commit alone and not for the
        // whole change.
        if (!callerFirst && (await actor.ended?.(trx, "shared"))) throw new CallerEnded();
        return result;
      });
    } catch (error) {
      if (error instanceof CallerEnded) {
        callerFirst = true;
        continue;
      }
      if (!(error instanceof AccessLockNeeded) || alone.has(error.place)) throw error;
      alone.add(error.place);
    }
  }
}

/**
 * A transaction on the platform database that may also change a tenant's
 * tables in a dedicated database. Those changes commit just before this one
 * does, and roll back if it fails first.
 */
export function transact<T>(db: Db, change: (trx: Trx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => {
    try {
      const result = await change(trx);
      await commitDataTransactions(trx);
      return result;
    } catch (error) {
      await rollbackDataTransactions(trx);
      throw error;
    }
  });
}
