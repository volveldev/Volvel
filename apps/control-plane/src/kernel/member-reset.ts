import { createHash, randomBytes } from "node:crypto";
import { newId } from "@volvel/db";
import { isOperator } from "./administer.js";
import type { Audit, Db, Principal, Trx } from "./audit.js";
import { type AccessSource, explainAccess, grants, makerMayStill } from "./authorize.js";
import { checkPassword } from "./endusers.js";
import { badRequest, conflict, forbiddenBecause, HttpError, notFound } from "./errors.js";
import type { Kernel } from "./kernel.js";
import { endEarlierSignIns, markProved } from "./sign-ins.js";
import { memberPasswordRefusedBy } from "./sso/people.js";

/** How long a member's reset link works. The same as an end user's. */
export const MEMBER_RESET_HOURS = 2;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

const gone = () =>
  new HttpError(
    410,
    "link_expired",
    "This link no longer works. It was used, it expired or it was canceled. Ask the person who gave it to you for a new one.",
  );

/**
 * Makes the one-time link that lets a member choose a new password. A link made earlier and not
 * used stops working. Nobody sees the password: whoever opens the link chooses it.
 *
 * `tenantId` is the tenant an admin acts in. An admin may reset only a person who belongs to
 * their tenant and to no other, and who holds nothing at the instance: otherwise the link would
 * hand them a way into places they do not run, and an operator makes it.
 */
export async function makeMemberResetLink(
  trx: Trx,
  audit: Audit,
  input: {
    memberId: string;
    caller: Principal;
    tenantId?: string;
    /**
     * Whether the link is handed back to the caller (no mail is set up). Where it is sent to the
     * member's own address and not returned, the caller cannot use it, so a tenant's `member:write`
     * is enough; where it comes back, the caller could sign in with it and must hold what the
     * member holds.
     */
    returnsLink?: boolean;
  },
): Promise<{
  member: { id: string; email: string; name: string };
  token: string;
  expiresAt: Date;
}> {
  const member = await trx
    .selectFrom("member")
    .select(["id", "email", "name", "disabled_at", "proved_at"])
    .where("id", "=", input.memberId)
    .forUpdate()
    .executeTakeFirst();
  if (!member) throw notFound("The member");
  const tenants = await mayMakeLink(trx, member, input);
  const refusedBy = await memberPasswordRefusedBy(trx, member.email);
  if (refusedBy) {
    throw conflict(
      `${member.email} signs in with ${refusedBy.name}, and passwords are turned off for them. There is no password to reset.`,
    );
  }
  await trx
    .deleteFrom("member_password_token")
    .where("member_id", "=", member.id)
    .where("used_at", "is", null)
    .execute();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + MEMBER_RESET_HOURS * 3_600_000);
  await trx
    .insertInto("member_password_token")
    .values({
      id: newId(),
      member_id: member.id,
      token_hash: hash(token),
      expires_at: expiresAt,
      // A link that is not handed back goes to the account's own address and nowhere else.
      mailed: !(input.returnsLink ?? true),
      made_by_type: input.caller.id ? input.caller.type : null,
      made_by_id: input.caller.id,
      made_in_tenant_id: input.tenantId ?? null,
    })
    .execute();
  // Who made it (the entry names the caller), and for whom. Never the token. Each tenant the
  // member belongs to has the entry in its own log: the link is a way into all of them.
  for (const tenantId of tenants.length > 0 ? tenants : [undefined]) {
    await audit({
      action: "member.password_link_created",
      targetType: "member",
      targetId: member.id,
      ...(tenantId !== undefined ? { tenantId } : {}),
      details: { email: member.email },
    });
  }
  return { member, token, expiresAt };
}

/**
 * The rules for making a member's password link, without making one. Returns the tenants the
 * member belongs to. They are checked again when a link that was handed back is used.
 */
async function mayMakeLink(
  trx: Trx,
  member: { id: string; email: string; disabled_at: Date | null; proved_at: Date | null },
  input: { caller: Principal; tenantId?: string; returnsLink?: boolean },
): Promise<string[]> {
  if (input.tenantId !== undefined) {
    const inTenant = await trx
      .selectFrom("tenant_member")
      .select("member_id")
      .where("tenant_id", "=", input.tenantId)
      .where("member_id", "=", member.id)
      .executeTakeFirst();
    if (!inTenant) throw notFound("The member");
  }
  if (member.id === input.caller.id) {
    throw badRequest("Change your own password on your Account screen.");
  }
  if (member.disabled_at) throw badRequest("This account is disabled. Enable it first.");
  if (input.tenantId !== undefined) {
    const elsewhere = await trx
      .selectFrom("tenant_member")
      .select("tenant_id")
      .where("member_id", "=", member.id)
      .where("tenant_id", "!=", input.tenantId)
      .executeTakeFirst();
    const atInstance = await trx
      .selectFrom("binding")
      .select("id")
      .where("scope_type", "=", "instance")
      .where("principal_type", "=", "member")
      .where("principal_id", "=", member.id)
      .executeTakeFirst();
    // An account of several tenants has no one tenant's admin to answer for it, so only an
    // operator makes its link. Except where nobody has proved the account and the link goes to its
    // own address: then the admin of any tenant it belongs to must be able to give the real owner
    // a way in, or the account would stay with whoever made it. The account of an operator, and a
    // link handed back to the caller, stay with operators.
    const unprovedAndMailed = !member.proved_at && !atInstance && !(input.returnsLink ?? true);
    if ((elsewhere || atInstance) && !unprovedAndMailed) {
      throw conflict(
        `${member.email} also belongs to another tenant or runs the instance, so only an operator can make a password link for them.`,
      );
    }
  }
  const tenants = (
    await trx
      .selectFrom("tenant_member")
      .select("tenant_id")
      .where("member_id", "=", member.id)
      .execute()
  ).map((row) => row.tenant_id);
  await mayMakeLinkFor(
    trx,
    input.caller,
    member.id,
    tenants,
    input.tenantId,
    input.returnsLink ?? true,
  );
  return tenants;
}

/** Which of these tenants this member has an open access grant on, now. */
export async function openGrantsOf(
  db: Db | Trx,
  memberId: string,
  tenants: readonly string[],
): Promise<Set<string>> {
  if (tenants.length === 0 || !memberId) return new Set();
  const open = await db
    .selectFrom("access_grant")
    .select("tenant_id")
    .where("member_id", "=", memberId)
    .where("tenant_id", "in", [...tenants])
    .where("revoked_at", "is", null)
    .where("expires_at", ">", new Date())
    .execute();
  return new Set(open.map((row) => row.tenant_id));
}

/** Whether this operator holds an open access grant on each of these tenants. */
async function holdsGrantOn(trx: Trx, operatorId: string, tenants: readonly string[]) {
  if (tenants.length === 0 || !operatorId || !(await isOperator(trx, operatorId))) return false;
  return (await openGrantsOf(trx, operatorId, tenants)).size === tenants.length;
}

/**
 * A link is a way to sign in as the member, so it follows the rules for reaching their data.
 * An operator needs an open access grant on every tenant the member belongs to, as for any
 * other read or change there. In a tenant, whoever makes it must hold at least what the member
 * holds there (an operator under a grant is the exception, as the grant is its own rule), so
 * that a person who may manage members cannot take over the tenant's admin. That last rule is
 * for a link that is handed back (`returnsLink`): a link mailed to the member's own address is
 * not seen by the caller, so `member:write` is enough.
 */
async function mayMakeLinkFor(
  trx: Trx,
  caller: Principal,
  memberId: string,
  tenants: readonly string[],
  tenantId: string | undefined,
  returnsLink: boolean,
) {
  if (tenantId === undefined) {
    if (tenants.length > 0 && !(await holdsGrantOn(trx, caller.id ?? "", tenants))) {
      throw notFound("The member");
    }
    return;
  }
  if (await holdsGrantOn(trx, caller.id ?? "", [tenantId])) return;
  if (!returnsLink) return;
  // Where a binding applies matters: a role held in one workspace is not held across the
  // tenant. What the member holds at the tenant must be held at the tenant by the caller, and
  // what they hold in a workspace may be held at the tenant or in that same workspace.
  const sourcesOf = async (who: Principal) =>
    (await explainAccess(trx, who, tenantId)).filter((source) => source.counts);
  const mine = await sourcesOf(caller);
  const theirs = await sourcesOf({ type: "member", id: memberId });
  const workspaceOf = (source: AccessSource) =>
    source.scope.type === "tenant" ? undefined : source.scope.workspaceId;
  const heldBy = (target: AccessSource) =>
    mine
      .filter(
        (source) =>
          source.scope.type === "tenant" ||
          (target.scope.type !== "tenant" &&
            source.scope.type === "workspace" &&
            workspaceOf(source) === workspaceOf(target)) ||
          (target.scope.type === "resource" &&
            source.scope.type === "resource" &&
            source.scope.resourceId === target.scope.resourceId),
      )
      .flatMap((source) => source.role.permissions);
  if (
    theirs.some((target) => target.role.permissions.some((held) => !grants(heldBy(target), held)))
  ) {
    throw forbiddenBecause(
      "That member holds more in this tenant than you do, so only someone who holds as much, or an operator with access to the tenant, can make their password link.",
    );
  }
}

/**
 * Whether whoever made a link that was handed back could make it now, in the tenant it was made in
 * (or at the instance): the same rules as when it was made, and the right to make one there.
 */
async function linkMayStillWork(
  trx: Trx,
  member: { id: string; email: string; disabled_at: Date | null; proved_at: Date | null },
  link: {
    made_by_type: string | null;
    made_by_id: string | null;
    made_in_tenant_id: string | null;
  },
): Promise<boolean> {
  const tenantId = link.made_in_tenant_id ?? undefined;
  const caller = await makerMayStill(
    trx,
    { type: link.made_by_type, id: link.made_by_id },
    "member:write",
    tenantId !== undefined ? { tenantId } : {},
  );
  if (!caller) return false;
  try {
    await mayMakeLink(trx, member, {
      caller,
      ...(tenantId !== undefined ? { tenantId } : {}),
      returnsLink: true,
    });
  } catch (error) {
    if (error instanceof HttpError) return false;
    throw error;
  }
  return true;
}

/**
 * Whose a link is, while it is still good. For showing the page. A link handed back that would be
 * refused when used (see `linkMayStillWork`) shows nothing about the account.
 */
export async function readMemberResetToken(db: Db | Trx, token: string) {
  const read = async (trx: Trx) => {
    const found = await trx
      .selectFrom("member_password_token")
      .innerJoin("member", "member.id", "member_password_token.member_id")
      .select([
        "member.id",
        "member.email",
        "member.name",
        "member.disabled_at",
        "member.proved_at",
        "member_password_token.expires_at",
        "member_password_token.mailed",
        "member_password_token.made_by_type",
        "member_password_token.made_by_id",
        "member_password_token.made_in_tenant_id",
      ])
      .where("member_password_token.token_hash", "=", hash(token))
      .where("member_password_token.used_at", "is", null)
      .where("member_password_token.expires_at", ">", new Date())
      .where("member.disabled_at", "is", null)
      .executeTakeFirst();
    if (!found) throw gone();
    if (!found.mailed && !(await linkMayStillWork(trx, found, found))) throw gone();
    return { email: found.email, name: found.name, expires_at: found.expires_at };
  };
  return db.isTransaction ? read(db as Trx) : db.transaction().execute(read);
}

/**
 * Sets the password from a link, once. Every sign-in the member had ends: the console's and the
 * apps' sessions, their personal API keys and their recovery codes. A reset is what is done when
 * someone else may know the old password, and what they made with it must not outlive it.
 */
export async function setMemberPasswordWithToken(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  input: { token: string; password: string },
) {
  checkPassword(input.password);
  const found = await trx
    .selectFrom("member_password_token")
    .select("member_id")
    .where("token_hash", "=", hash(input.token))
    .executeTakeFirst();
  if (!found) throw gone();
  // The account first, then the link: in that order everywhere (see `holdAccount`). A change to
  // where the account stands waits for this to finish, or this waits for it and sees it.
  const member = await trx
    .selectFrom("member")
    .select(["id", "email", "disabled_at", "proved_at"])
    .where("id", "=", found.member_id)
    .forUpdate()
    .executeTakeFirst();
  const taken = await trx
    .updateTable("member_password_token")
    .set({ used_at: new Date() })
    .where("token_hash", "=", hash(input.token))
    .where("used_at", "is", null)
    .where("expires_at", ">", new Date())
    .returning(["member_id", "mailed", "made_by_type", "made_by_id", "made_in_tenant_id"])
    .executeTakeFirst();
  if (!taken) throw gone();
  if (!member || member.disabled_at) throw gone();
  // A link handed back is a way in for whoever made it. It works only while they could still make
  // it: the account belongs to that tenant alone and holds nothing at the instance, and they still
  // hold as much as it does.
  if (!taken.mailed && !(await linkMayStillWork(trx, member, taken))) throw gone();
  const refusedBy = await memberPasswordRefusedBy(trx, member.email);
  if (refusedBy) {
    throw new HttpError(
      403,
      "sso_required",
      `Sign in with ${refusedBy.name}. Passwords are turned off for you.`,
    );
  }
  const passwordHash = await (await kernel.auth.$context).password.hash(input.password);
  const now = new Date();
  const updated = await trx
    .updateTable("member_account" as never)
    .set({ password: passwordHash, updated_at: now } as never)
    .where("member_id" as never, "=", member.id as never)
    .where("provider_id" as never, "=", "credential" as never)
    .returning("id" as never)
    .executeTakeFirst();
  // A member imported without a password has no credential account yet.
  if (!updated) {
    await trx
      .insertInto("member_account" as never)
      .values({
        id: newId(),
        member_id: member.id,
        account_id: member.id,
        provider_id: "credential",
        password: passwordHash,
        created_at: now,
        updated_at: now,
      } as never)
      .execute();
  }
  await trx
    .deleteFrom("member_password_token")
    .where("member_id", "=", member.id)
    .where("used_at", "is", null)
    .execute();
  await endEarlierSignIns(trx, audit, member.id, "password_reset");
  // A link that went only to the account's own address shows its owner chose this password. One
  // that was handed to whoever asked for it shows nothing about who is using it.
  if (taken.mailed) await markProved(trx, member.id);
  // Who now knows the password: nobody but the owner if it was mailed to them; the one who was
  // handed the link otherwise. Only the last one counts.
  await trx
    .updateTable("member")
    .set(
      taken.mailed || !taken.made_by_id
        ? { password_set_by_type: null, password_set_by_id: null }
        : { password_set_by_type: taken.made_by_type, password_set_by_id: taken.made_by_id },
    )
    .where("id", "=", member.id)
    .execute();
  await audit({ action: "member.password_reset", targetType: "member", targetId: member.id });
}
