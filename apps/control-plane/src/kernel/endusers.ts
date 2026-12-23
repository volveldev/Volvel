import { createHash, randomBytes } from "node:crypto";
import { newId, sql } from "@volvel/db";
import { MIN_PASSWORD_LENGTH } from "../config.js";
import type { Audit, Db, Principal, Trx } from "./audit.js";
import { makerMayStill } from "./authorize.js";
import { badRequest, conflict, HttpError, notFound } from "./errors.js";
import type { Kernel } from "./kernel.js";
import { endUserPasswordRefusedBy } from "./sso/people.js";

/** How long an invitation stays good, and how long a reset does. */
export const INVITE_DAYS = 7;
export const RESET_HOURS = 2;
/** How long the link that sign-up mails stays good (#31). */
export const PROVE_HOURS = 48;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function cleanEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (email.length > 320 || !EMAIL.test(email)) {
    throw badRequest("That is not an email address.", [
      { path: "/email", message: "must be an email address" },
    ]);
  }
  return email;
}

export function checkPassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
    throw badRequest(`A password must be at least ${MIN_PASSWORD_LENGTH} characters.`, [
      { path: "/password", message: `must be ${MIN_PASSWORD_LENGTH} to 200 characters` },
    ]);
  }
}

const passwords = async (kernel: Kernel) => (await kernel.auth.$context).password;

/**
 * Adds a person to a tenant's end-user pool. Without a password the account
 * cannot be signed in to until an invitation link is used.
 */
export async function createEndUser(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  input: {
    tenantId: string;
    email: string;
    name?: string;
    password?: string;
    /** Signed up where mail is sent: no sign-in until the mailed link is used. */
    awaitingProof?: boolean;
    /** An identity provider vouched for the address. */
    proved?: boolean;
  },
  how: "created" | "signed_up" = "created",
) {
  const email = cleanEmail(input.email);
  if (input.password !== undefined) checkPassword(input.password);
  const taken = await trx
    .selectFrom("end_user")
    .select("id")
    .where("tenant_id", "=", input.tenantId)
    .where("email", "=", email)
    .executeTakeFirst();
  if (taken) throw conflict("An end user with that email already exists in this tenant.");
  const row = await trx
    .insertInto("end_user")
    .values({
      id: newId(),
      tenant_id: input.tenantId,
      email,
      name: input.name?.trim() ?? "",
      password_hash:
        input.password === undefined ? null : await (await passwords(kernel)).hash(input.password),
      awaiting_proof: input.awaitingProof ?? false,
      email_proved_at: input.proved ? new Date() : null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await audit({
    action: `end_user.${how}`,
    targetType: "end_user",
    targetId: row.id,
    tenantId: input.tenantId,
    details: { email },
  });
  return row;
}

/**
 * Locks the end user's row until the transaction ends. Using or making a link calls it first. The
 * row is locked before the person's links, in that order everywhere, as a change of the password
 * and disabling the account do: two such changes at the same moment wait for each other.
 * (`for no key update`: rows that only refer to the person can still be added meanwhile.)
 */
async function holdEndUser(trx: Trx, endUserId: string): Promise<void> {
  await trx
    .selectFrom("end_user")
    .select("id")
    .where("id", "=", endUserId)
    .forNoKeyUpdate()
    .execute();
}

/** Uses a link, once, with the row of the person it is for locked first. Undefined when it is not good. */
async function takeLink(
  trx: Trx,
  input: { tenantId: string; token: string },
  purposes: ("invite" | "reset" | "prove")[],
) {
  const link = await trx
    .selectFrom("end_user_token")
    .select("end_user_id")
    .where("token_hash", "=", hash(input.token))
    .where("tenant_id", "=", input.tenantId)
    .executeTakeFirst();
  if (!link) return undefined;
  await holdEndUser(trx, link.end_user_id);
  return trx
    .updateTable("end_user_token")
    .set({ used_at: new Date() })
    .where("token_hash", "=", hash(input.token))
    .where("purpose", "in", purposes)
    .where("used_at", "is", null)
    .where("expires_at", ">", new Date())
    .returning(["end_user_id", "purpose", "mailed", "made_by_type", "made_by_id"])
    .executeTakeFirst();
}

/**
 * Ends every link an end user has not used yet: invitations and resets alike. Setting or
 * changing a password, and disabling the account, each call it, so that an older link cannot
 * set a password after the person (or their staff) has moved on.
 */
export async function endUnusedTokens(trx: Trx, endUserId: string): Promise<void> {
  await trx
    .deleteFrom("end_user_token")
    .where("end_user_id", "=", endUserId)
    .where("used_at", "is", null)
    .execute();
}

/**
 * Makes a one-time link token for setting a password. Earlier unused tokens of
 * the same purpose stop working, so only the newest link is good.
 */
export async function createPasswordToken(
  trx: Trx,
  user: { id: string; tenantId: string },
  purpose: "invite" | "reset" | "prove",
  /** Who of the tenant made it for the person. They must still hold `end_user:write` when it is used. */
  madeBy?: Principal,
): Promise<{ token: string; expiresAt: Date }> {
  await holdEndUser(trx, user.id);
  await trx
    .deleteFrom("end_user_token")
    .where("end_user_id", "=", user.id)
    .where("purpose", "=", purpose)
    .where("used_at", "is", null)
    .execute();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    Date.now() +
      (purpose === "invite"
        ? INVITE_DAYS * 86_400_000
        : purpose === "prove"
          ? PROVE_HOURS * 3_600_000
          : RESET_HOURS * 3_600_000),
  );
  await trx
    .insertInto("end_user_token")
    .values({
      id: newId(),
      tenant_id: user.tenantId,
      end_user_id: user.id,
      purpose,
      token_hash: hash(token),
      expires_at: expiresAt,
      made_by_type: madeBy?.id ? madeBy.type : null,
      made_by_id: madeBy?.id ?? null,
    })
    .execute();
  return { token, expiresAt };
}

/** How many reset links may be good at once for one person who asks for them themselves. */
const MAX_PENDING_RESETS = 5;

/**
 * A reset link that the person, or anyone who knows their email, asked for. Unlike
 * `createPasswordToken` it does not end the links already sent: those are in the person's
 * mail, and a stranger asking again must not be able to cancel them. Using any one of them
 * ends the rest. At most MAX_PENDING_RESETS are good at once; past that the oldest is
 * replaced by the new one, so a person is never left without a link they asked for.
 */
export async function createRequestedResetToken(
  trx: Trx,
  user: { id: string; tenantId: string },
): Promise<{ token: string; expiresAt: Date } | undefined> {
  await holdEndUser(trx, user.id);
  const mine = () =>
    trx
      .selectFrom("end_user_token")
      .where("end_user_id", "=", user.id)
      .where("purpose", "=", "reset")
      .where("used_at", "is", null);
  await trx
    .deleteFrom("end_user_token")
    .where("end_user_id", "=", user.id)
    .where("purpose", "=", "reset")
    .where("used_at", "is", null)
    .where("expires_at", "<=", new Date())
    .execute();
  const open = await mine()
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .executeTakeFirstOrThrow();
  if (Number(open.n) >= MAX_PENDING_RESETS) {
    // Past the most, the oldest is replaced: someone who fills the places must not be able to leave
    // the person without a new link for hours.
    const oldest = await mine()
      .select("id")
      .orderBy("expires_at", "asc")
      .limit(Number(open.n) - MAX_PENDING_RESETS + 1)
      .execute();
    await trx
      .deleteFrom("end_user_token")
      .where(
        "id",
        "in",
        oldest.map((row) => row.id),
      )
      .execute();
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + RESET_HOURS * 3_600_000);
  await trx
    .insertInto("end_user_token")
    .values({
      id: newId(),
      tenant_id: user.tenantId,
      end_user_id: user.id,
      purpose: "reset",
      token_hash: hash(token),
      expires_at: expiresAt,
      // Made only where mail is sent, and only ever sent to the address: never shown to anyone.
      mailed: true,
      made_by_type: null,
      made_by_id: null,
    })
    .execute();
  return { token, expiresAt };
}

/** The link went to the address by mail, so using it proves the address (#31). */
export async function noteMailed(db: Db | Trx, token: string): Promise<void> {
  await db
    .updateTable("end_user_token")
    .set({ mailed: true })
    .where("token_hash", "=", hash(token))
    .execute();
}

/** The address is proved, from now on. Once proved it stays proved: the time is the first proof. */
export async function markEndUserProved(db: Db | Trx, endUserId: string): Promise<void> {
  await db
    .updateTable("end_user")
    .set((eb) => ({
      email_proved_at: eb.fn.coalesce("email_proved_at", eb.val(new Date())),
      awaiting_proof: false,
    }))
    .where("id", "=", endUserId)
    .execute();
}

/**
 * Uses the link sign-up mailed, once: the address is proved, and the account may sign in.
 * Signs nobody in by itself; the caller does.
 */
export async function proveWithToken(
  trx: Trx,
  audit: Audit,
  input: { tenantId: string; token: string },
) {
  const taken = await takeLink(trx, input, ["prove"]);
  if (!taken) {
    throw new HttpError(
      410,
      "link_expired",
      "This link no longer works. It was used, it expired or it was canceled. Sign in to get a new one by email.",
    );
  }
  await markEndUserProved(trx, taken.end_user_id);
  const user = await trx
    .selectFrom("end_user")
    .selectAll()
    .where("id", "=", taken.end_user_id)
    .where("disabled_at", "is", null)
    .executeTakeFirst();
  if (!user) throw notFound("The account");
  await audit({
    action: "end_user.email_proved",
    targetType: "end_user",
    targetId: user.id,
    tenantId: input.tenantId,
    details: { email: user.email },
  });
  return user;
}

/**
 * Mails the link that proves the address, at the portal given. A newer link ends an older one
 * not used yet. True when the mail went: false where the instance sends none, or sending failed.
 */
export async function sendProofLink(
  kernel: Kernel,
  tenant: { id: string; name: string },
  user: { id: string; email: string },
  portal: string,
): Promise<boolean> {
  if (!kernel.mail.configured) return false;
  const made = await kernel.db
    .transaction()
    .execute((trx) => createPasswordToken(trx, { id: user.id, tenantId: tenant.id }, "prove"));
  const url = `${portal}/prove?token=${made.token}`;
  const sent = await kernel.mail.send({
    to: user.email,
    subject: `Finish making your account at ${tenant.name}`,
    text: `Open this link to finish making your account at ${tenant.name}, and to sign in:\n${url}\n\nThe link works once, until ${made.expiresAt.toUTCString()}. If you did not make an account, you can ignore this message: without the link nobody can sign in to it.\n`,
  });
  if (sent) await noteMailed(kernel.db, made.token);
  return Boolean(sent);
}

/**
 * Sign-in is refused to an account that signed up where mail is sent and has not used its link.
 * Said only after the password matched, so it tells a stranger nothing.
 */
export function refuseUnproved(user: { awaiting_proof: boolean; email: string }): void {
  if (!user.awaiting_proof) return;
  throw new HttpError(
    403,
    "email_unproved",
    `Open the link sent to ${user.email} to finish making your account. Signing in again sends a new one.`,
  );
}

/** Who the link sign-up mailed is for, while it is still good. For showing the page. */
export async function readProofToken(db: Db | Trx, tenantId: string, token: string) {
  return db
    .selectFrom("end_user_token")
    .innerJoin("end_user", "end_user.id", "end_user_token.end_user_id")
    .select(["end_user.id", "end_user.email"])
    .where("end_user_token.token_hash", "=", hash(token))
    .where("end_user_token.tenant_id", "=", tenantId)
    .where("end_user_token.purpose", "=", "prove")
    .where("end_user_token.used_at", "is", null)
    .where("end_user_token.expires_at", ">", new Date())
    .where("end_user.disabled_at", "is", null)
    .executeTakeFirst();
}

/**
 * Whether a link someone of the tenant made and was handed back still works: they must still hold
 * `end_user:write` there. A mailed link went only to the person, and one they asked for themselves
 * has no maker: neither needs anything.
 */
async function makerStillMakes(
  db: Db | Trx,
  tenantId: string,
  link: { mailed: boolean; made_by_type: string | null; made_by_id: string | null },
): Promise<boolean> {
  if (link.mailed || !link.made_by_id) return true;
  return (
    (await makerMayStill(db, { type: link.made_by_type, id: link.made_by_id }, "end_user:write", {
      tenantId,
    })) !== undefined
  );
}

/** Who a link token is for, while it is still good. For showing the form. */
export async function readPasswordToken(db: Db | Trx, tenantId: string, token: string) {
  const found = await db
    .selectFrom("end_user_token")
    .innerJoin("end_user", "end_user.id", "end_user_token.end_user_id")
    .select([
      "end_user.id",
      "end_user.email",
      "end_user.name",
      "end_user_token.purpose",
      "end_user_token.mailed",
      "end_user_token.made_by_type",
      "end_user_token.made_by_id",
    ])
    .where("end_user_token.token_hash", "=", hash(token))
    .where("end_user_token.purpose", "in", ["invite", "reset"])
    .where("end_user_token.tenant_id", "=", tenantId)
    .where("end_user_token.used_at", "is", null)
    .where("end_user_token.expires_at", ">", new Date())
    .where("end_user.disabled_at", "is", null)
    .executeTakeFirst();
  if (!found || !(await makerStillMakes(db, tenantId, found))) return undefined;
  return { id: found.id, email: found.email, name: found.name, purpose: found.purpose };
}

/**
 * Sets a password from a link, once. Every sign-in the person had is ended: a
 * reset is what someone does when they think another person knows the old one.
 */
export async function setPasswordWithToken(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  input: { tenantId: string; token: string; password: string; name?: string },
) {
  checkPassword(input.password);
  const taken = await takeLink(trx, input, ["invite", "reset"]);
  if (!taken || !(await makerStillMakes(trx, input.tenantId, taken))) {
    throw new HttpError(
      410,
      "link_expired",
      "This link no longer works. It was used, it expired or it was canceled. Ask for a new one.",
    );
  }
  const invited = await trx
    .selectFrom("end_user")
    .select("email")
    .where("id", "=", taken.end_user_id)
    .executeTakeFirst();
  // Where single sign-on is required a password would be no use, so none is set.
  const required = invited
    ? await endUserPasswordRefusedBy(trx, input.tenantId, invited.email)
    : undefined;
  if (required) {
    throw new HttpError(
      403,
      "sso_required",
      `Sign in with ${required.name}. Passwords are turned off here.`,
    );
  }
  const user = await trx
    .updateTable("end_user")
    .set({
      password_hash: await (await passwords(kernel)).hash(input.password),
      updated_at: new Date(),
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    })
    .where("id", "=", taken.end_user_id)
    .where("disabled_at", "is", null)
    .returningAll()
    .executeTakeFirst();
  if (!user) throw notFound("The account");
  // A link that went to the address by mail proves it: whoever used it reads that mailbox.
  if (taken.mailed) await markEndUserProved(trx, user.id);
  await endUnusedTokens(trx, user.id);
  await trx
    .deleteFrom("app_session")
    .where("principal_type", "=", "end_user")
    .where("principal_id", "=", user.id)
    .execute();
  await audit({
    action: taken.purpose === "invite" ? "end_user.invitation_accepted" : "end_user.password_reset",
    targetType: "end_user",
    targetId: user.id,
    tenantId: input.tenantId,
  });
  return user;
}

// A hash of nothing anyone uses, so that a wrong email takes as long as a wrong password.
let decoy: Promise<string> | undefined;

/** The end user with that email and password, or null. Says nothing about which was wrong. */
export async function checkEndUserPassword(
  kernel: Kernel,
  tenantId: string,
  rawEmail: string,
  password: string,
) {
  const hasher = await passwords(kernel);
  const email = rawEmail.trim().toLowerCase();
  const user = await kernel.db
    .selectFrom("end_user")
    .selectAll()
    .where("tenant_id", "=", tenantId)
    .where("email", "=", email)
    .executeTakeFirst();
  decoy ??= hasher.hash(randomBytes(24).toString("hex"));
  const stored = user?.password_hash ?? (await decoy);
  const matches = await hasher.verify({ hash: stored, password }).catch(() => false);
  if (!user?.password_hash || user.disabled_at || !matches) return null;
  return user;
}

export async function changeEndUserPassword(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  input: {
    tenantId: string;
    id: string;
    current: string;
    password: string;
    keepSessionId?: string;
  },
) {
  checkPassword(input.password);
  const hasher = await passwords(kernel);
  const user = await trx
    .selectFrom("end_user")
    .select(["id", "password_hash"])
    .where("id", "=", input.id)
    .where("tenant_id", "=", input.tenantId)
    .forUpdate()
    .executeTakeFirst();
  if (!user) throw notFound("The account");
  const matches =
    user.password_hash !== null &&
    (await hasher.verify({ hash: user.password_hash, password: input.current }).catch(() => false));
  if (!matches) throw badRequest("The current password is not right.");
  await trx
    .updateTable("end_user")
    .set({ password_hash: await hasher.hash(input.password), updated_at: new Date() })
    .where("id", "=", user.id)
    .execute();
  await endUnusedTokens(trx, user.id);
  // Every other sign-in ends. The one that made the change stays.
  let others = trx
    .deleteFrom("app_session")
    .where("principal_type", "=", "end_user")
    .where("principal_id", "=", user.id);
  if (input.keepSessionId) others = others.where("id", "!=", input.keepSessionId);
  await others.execute();
  await audit({
    action: "end_user.password_changed",
    targetType: "end_user",
    targetId: user.id,
    tenantId: input.tenantId,
  });
}

/** Whether people may make their own account in this tenant. */
export async function signUpAllowed(db: Db | Trx, tenantId: string): Promise<boolean> {
  const portal = await db
    .selectFrom("tenant_portal")
    .select("sign_up")
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  return portal?.sign_up ?? false;
}

/**
 * What an app may know about the end user using it: the names of their
 * groups and their attributes. Empty for anyone who is not an end user of
 * this tenant. It is their own information, which the tables' rules already
 * act on, so an app can say which clinic is theirs without guessing.
 */
export async function endUserIdentity(
  db: Db | Trx,
  tenantId: string,
  principal: { type: string; id: string | null },
): Promise<{
  groups: string[];
  groupKeys: string[];
  attributes: Record<string, string>;
  emailProved?: boolean;
}> {
  const nobody = { groups: [], groupKeys: [], attributes: {} };
  if (principal.type !== "end_user" || !principal.id) return nobody;
  const user = await db
    .selectFrom("end_user")
    .select(["attributes", "email", "email_proved_at"])
    .where("id", "=", principal.id)
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  if (!user) return nobody;
  const groups = await db
    .selectFrom("end_user_group_member")
    .innerJoin("end_user_group", "end_user_group.id", "end_user_group_member.group_id")
    .select(["end_user_group.name", "end_user_group.key"])
    .where("end_user_group_member.end_user_id", "=", principal.id)
    .where("end_user_group.tenant_id", "=", tenantId)
    .orderBy("end_user_group.name")
    .execute();
  return {
    groups: groups.map((group) => group.name),
    // What an app decides by: a group's key is the same whatever the group is called.
    groupKeys: groups.map((group) => group.key),
    attributes: endUserAttributes(user),
    emailProved: user.email_proved_at !== null,
  };
}

/**
 * An end user's attributes as rules and apps see them. `email` is built in: it holds the address
 * once it is proved, and nothing before, so a rule that matches it never matches a typed address
 * (#31). A tenant's own attribute of that name is replaced.
 */
export function endUserAttributes(user: {
  attributes: Record<string, string> | null;
  email: string;
  email_proved_at: Date | null;
}): Record<string, string> {
  const { email: _theirs, ...own } = user.attributes ?? {};
  return user.email_proved_at ? { ...own, email: user.email } : own;
}

/** An attribute's name, with how many of a tenant's end users carry it. */
export interface AttributeName {
  name: string;
  count: number;
  /** `email`: set by the platform once a person's address is proved, never by hand. */
  builtIn?: true;
}

/**
 * The names of the attributes a tenant's end users carry, each with how many carry it, the most
 * carried first. These are what a row rule's `attribute` can match: end users are the only people
 * with attributes (a member's or a service account's claim has none), and `email` is built in,
 * carried by everyone whose address is proved (`endUserAttributes`). Names only, never a value.
 */
export async function attributeNames(db: Db | Trx, tenantId: string): Promise<AttributeName[]> {
  const [own, proved] = await Promise.all([
    sql<{ name: string; count: number }>`
      select carried.key as name, count(*)::int as count
      from end_user, jsonb_object_keys(
        case when jsonb_typeof(end_user.attributes) = 'object'
          then end_user.attributes else '{}'::jsonb end
      ) as carried(key)
      where end_user.tenant_id = ${tenantId} and carried.key <> 'email'
      group by carried.key`.execute(db),
    db
      .selectFrom("end_user")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("tenant_id", "=", tenantId)
      .where("email_proved_at", "is not", null)
      .executeTakeFirst(),
  ]);
  const names: AttributeName[] = [
    ...own.rows,
    { name: "email", count: Number(proved?.count ?? 0), builtIn: true },
  ];
  return names.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
