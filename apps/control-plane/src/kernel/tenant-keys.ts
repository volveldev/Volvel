import type { Db, Trx } from "./audit.js";
import type { Vault } from "./crypto.js";

/*
 * Every secret, connection credential and Git credential of a tenant is sealed with the tenant's
 * data key, and that key is sealed with the master key: rotating the master key rewraps it alone.
 */

async function storedKey(db: Db | Trx, vault: Vault, tenantId: string) {
  const row = await db
    .selectFrom("tenant_key")
    .select("wrapped_key")
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  return row && vault.unwrapTenantKey(tenantId, row.wrapped_key);
}

/** The tenant's data key, to open what was sealed with it. Read only: a key made now opens nothing. */
export async function tenantKey(db: Db | Trx, vault: Vault, tenantId: string): Promise<Buffer> {
  const key = await storedKey(db, vault, tenantId);
  if (!key) throw new Error("The tenant has no data key, so nothing sealed for it can be opened.");
  return key;
}

/** The tenant's data key, to seal something with: made when the tenant has none. */
export async function sealingKey(db: Db | Trx, vault: Vault, tenantId: string): Promise<Buffer> {
  const key = await storedKey(db, vault, tenantId);
  if (key) return key;
  // If two requests race, one insert wins, the other waits for it, and both read the winner's key.
  await db
    .insertInto("tenant_key")
    .values({ tenant_id: tenantId, wrapped_key: vault.newTenantKey(tenantId).wrapped })
    .onConflict((oc) => oc.column("tenant_id").doNothing())
    .execute();
  return tenantKey(db, vault, tenantId);
}
