import { newId } from "@volvel/db";
import { SSO_REFUSAL_WORDS, type SsoRefusalReason } from "@volvel/manifest";
import { changingAccess } from "../access-lock.js";
import { isOperator } from "../administer.js";
import { type Actor, type Audit, type Db, type Trx, writeAudit } from "../audit.js";
import { createEndUser, markEndUserProved } from "../endusers.js";
import { HttpError } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { INSTANCE_ONLY_ROLE } from "../kinds.js";
import {
  endSignInsOnFirstTie,
  holdAccount,
  holdsAnyPlace,
  markProved,
  startOverIfUnproved,
} from "../sign-ins.js";
import { domainOfEmail, type Provider, provedDomains } from "./providers.js";

/** What a provider said about the person who signed in, after its answer was checked. */
export interface Asserted {
  /** The provider's own, lasting name for the person. */
  subject: string;
  email: string | undefined;
  /** What the provider says about the email: verified, not verified, or nothing. */
  emailVerified: boolean | undefined;
  name: string | undefined;
  groups: string[];
  attributes: Record<string, string>;
}

export type RefusalReason = SsoRefusalReason;

/** A sign-in that was refused, with a reason for the record and words for the person. */
export class SsoRefusal extends Error {
  readonly reason: RefusalReason;
  /** More for the audit log and for an administrator. Never shown to the person signing in. */
  readonly detail: string | undefined;

  /** The words are the reason's own, the same wherever it is said; the second argument is no longer used. */
  constructor(reason: RefusalReason, _said: string, detail?: string) {
    super(SSO_REFUSAL_WORDS[reason]);
    this.name = "SsoRefusal";
    this.reason = reason;
    this.detail = detail;
  }
}

export interface Resolved {
  principalType: "member" | "end_user";
  principalId: string;
  /** Whether the person was made by this sign-in, or tied to the provider by it. */
  created: boolean;
  linked: boolean;
  groupsAdded: string[];
  groupsRemoved: string[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Finds, or makes, the person a provider's answer stands for, and sets their
 * groups and attributes from it.
 *
 * A person is found by the provider's subject. Email is used once, to tie an
 * account to a subject the first time, and only when it can be believed: for
 * a member, when the email's domain is one the provider has proved; for an end
 * user, the same, or when the tenant has said to take the provider's word.
 */
export async function resolvePerson(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  provider: Provider,
  asserted: Asserted,
): Promise<Resolved> {
  const tenantId = provider.tenantId;
  const principalType = provider.audience === "members" ? "member" : "end_user";
  const link = await trx
    .selectFrom("identity_link")
    .select(["id", "principal_id", "email"])
    .where("provider_id", "=", provider.id)
    .where("subject", "=", asserted.subject)
    .executeTakeFirst();

  let principalId = link?.principal_id;
  let created = false;
  const email = asserted.email?.trim().toLowerCase();

  if (!principalId) {
    if (!email || email.length > 320 || !EMAIL.test(email)) {
      throw new SsoRefusal(
        "no_email",
        "The identity provider did not send an email address.",
        "No email came with the sign-in. Check which claim holds it.",
      );
    }
    if (asserted.emailVerified === false) {
      throw new SsoRefusal(
        "email_unverified",
        "The identity provider says this email address has not been verified.",
      );
    }
    const proved = (await provedDomains(trx, provider.id)).has(domainOfEmail(email) ?? "");

    if (principalType === "member") {
      // A member is one person on the whole instance, so nothing less than the domain will do.
      if (!proved) {
        throw new SsoRefusal(
          "domain_not_proved",
          "This email address is not in a domain this sign-in is set up for.",
          `The domain of ${email} has not been proved for this provider.`,
        );
      }
      const existing = await trx
        .selectFrom("member")
        .select("id")
        .where("email", "=", email)
        .executeTakeFirst();
      if (existing) principalId = existing.id;
      else {
        if (!provider.provision) throw noAccount(email);
        principalId = newId();
        const now = new Date();
        await trx
          .insertInto("member")
          .values({
            id: principalId,
            email,
            name: asserted.name?.trim() || email,
            email_verified: true,
            created_at: now,
            updated_at: now,
          })
          .execute();
        await audit({
          action: "member.created",
          targetType: "member",
          targetId: principalId,
          details: { email, identityProvider: provider.name },
        });
        created = true;
      }
    } else {
      const existing = await trx
        .selectFrom("end_user")
        .select("id")
        .where("tenant_id", "=", tenantId as string)
        .where("email", "=", email)
        .executeTakeFirst();
      if (existing) {
        const onItsWord =
          (provider.config.trustEmail ?? false) &&
          (provider.protocol === "saml" || asserted.emailVerified === true);
        if (!proved && !onItsWord) {
          throw new SsoRefusal(
            "email_not_trusted",
            "An account with this email address exists, and this sign-in is not set up to take it over.",
            `An end user ${email} exists. Prove the email's domain for this provider, or let the provider's word on emails be taken.`,
          );
        }
        principalId = existing.id;
      } else {
        if (!provider.provision) throw noAccount(email);
        const user = await createEndUser(kernel, trx, audit, {
          tenantId: tenantId as string,
          email,
          ...(asserted.name?.trim() ? { name: asserted.name.trim() } : {}),
        });
        principalId = user.id;
        created = true;
      }
    }

    if (principalType === "member") await refuseInstanceMember(trx, provider, principalId, email);
    // One person has one subject at a provider. A second is someone else using their email.
    const other = await trx
      .selectFrom("identity_link")
      .select("id")
      .where("provider_id", "=", provider.id)
      .where("principal_id", "=", principalId)
      .executeTakeFirst();
    if (other) {
      throw new SsoRefusal(
        "email_not_trusted",
        "This account is already tied to another sign-in at the identity provider.",
        `The account of ${email} is linked to a different subject. Remove that link if the person's identity at the provider was replaced.`,
      );
    }
    await trx
      .insertInto("identity_link")
      .values({
        id: newId(),
        provider_id: provider.id,
        tenant_id: tenantId,
        subject: asserted.subject,
        principal_type: principalType,
        principal_id: principalId,
        email,
        last_signed_in_at: new Date(),
      })
      .execute();
    await audit({
      action: "identity_link.created",
      targetType: principalType,
      targetId: principalId,
      tenantId: tenantId,
      details: { identityProvider: provider.name, email, created },
    });
    // An account that was there before now has the provider vouching for its owner: what signed
    // in as it until now (a password someone else chose, keys, codes) does not carry over.
    if (principalType === "member" && !created) {
      await endSignInsOnFirstTie(trx, audit, principalId, email);
    }
  } else {
    await trx
      .updateTable("identity_link")
      .set({ last_signed_in_at: new Date(), ...(email ? { email } : {}) })
      .where("id", "=", link?.id as string)
      .execute();
  }

  if (principalType === "member") {
    const member = await trx
      .selectFrom("member")
      .select(["id", "disabled_at"])
      .where("id", "=", principalId)
      .executeTakeFirst();
    if (!member) throw noAccount(email ?? asserted.subject);
    if (member.disabled_at) {
      throw new SsoRefusal("disabled", "This account has been turned off.");
    }
    await refuseInstanceMember(trx, provider, principalId, email ?? asserted.subject);
    // The person signed in through a provider that has proved their email's domain: the account
    // is theirs. Before the tenant is joined, so that joining ends nothing of theirs.
    const address = email ?? link?.email ?? undefined;
    if (address && (await provedDomains(trx, provider.id)).has(domainOfEmail(address) ?? "")) {
      await markProved(trx, principalId);
    }
    if (tenantId !== null) await ensureTenantMember(trx, audit, provider, tenantId, principalId);
  } else {
    const user = await trx
      .selectFrom("end_user")
      .select(["id", "disabled_at", "attributes"])
      .where("id", "=", principalId)
      .where("tenant_id", "=", tenantId as string)
      .executeTakeFirst();
    if (!user) throw noAccount(email ?? asserted.subject);
    if (user.disabled_at) {
      throw new SsoRefusal("disabled", "This account has been turned off.");
    }
    await setAttributes(trx, provider, principalId, user.attributes, asserted.attributes);
    // The provider vouched for the address (#31): its domain is proved for this provider, the
    // provider says it verified it, or the tenant takes a SAML provider's word on emails.
    const address = email ?? link?.email ?? undefined;
    const vouched =
      (address !== undefined &&
        (await provedDomains(trx, provider.id)).has(domainOfEmail(address) ?? "")) ||
      asserted.emailVerified === true ||
      (provider.protocol === "saml" && (provider.config.trustEmail ?? false));
    if (vouched) await markEndUserProved(trx, principalId);
  }

  const groups =
    tenantId === null
      ? { added: [], removed: [] }
      : await syncGroups(
          trx,
          provider,
          principalType,
          principalId,
          // Where groups are pushed, a sign-in does not say which the person is in.
          provider.scim.groups === "scim"
            ? await pushedGroups(trx, provider.id, principalId)
            : asserted.groups,
        );
  if (groups.added.length > 0 || groups.removed.length > 0) {
    await audit({
      action: "sso.groups_changed",
      targetType: principalType,
      targetId: principalId,
      tenantId: tenantId,
      details: { identityProvider: provider.name, added: groups.added, removed: groups.removed },
    });
  }
  return {
    principalType,
    principalId,
    created,
    linked: !link,
    groupsAdded: groups.added,
    groupsRemoved: groups.removed,
  };
}

/**
 * Whether a person holds access at the instance. A tenant's provider does not sign them in:
 * whoever runs a tenant's directory could otherwise sign in as an operator by an email in a
 * domain they prove. An operator uses a password, or the instance's own provider.
 */
export async function holdsInstanceAccess(trx: Trx | Db, memberId: string): Promise<boolean> {
  const held = await trx
    .selectFrom("binding")
    .select("id")
    .where("scope_type", "=", "instance")
    .where("principal_type", "=", "member")
    .where("principal_id", "=", memberId)
    .executeTakeFirst();
  return held !== undefined;
}

async function refuseInstanceMember(trx: Trx, provider: Provider, memberId: string, who: string) {
  if (provider.tenantId === null || !(await holdsInstanceAccess(trx, memberId))) return;
  throw new SsoRefusal(
    "runs_instance",
    "This account runs the instance, and a tenant's sign-in does not open it. Sign in with your password or the instance's provider.",
    `${who} holds access at the instance, and the provider belongs to a tenant.`,
  );
}

/**
 * The name of the identity provider whose directory pushes this member's name, when one does.
 * A name a directory owns is changed there: a change made here would be undone by its next push.
 */
export async function nameOwnedBy(db: Db | Trx, memberId: string): Promise<string | undefined> {
  const row = await db
    .selectFrom("scim_user")
    .innerJoin("identity_provider", "identity_provider.id", "scim_user.provider_id")
    .select("identity_provider.name")
    .where("scim_user.principal_id", "=", memberId)
    .where("scim_user.principal_type", "=", "member")
    .executeTakeFirst();
  return row?.name;
}

/** The names of the pushed groups a person is in. */
async function pushedGroups(trx: Trx, providerId: string, principalId: string) {
  const rows = await trx
    .selectFrom("scim_group_member")
    .innerJoin("scim_group", "scim_group.id", "scim_group_member.group_id")
    .innerJoin("scim_user", "scim_user.id", "scim_group_member.user_id")
    .select("scim_group.display_name")
    .where("scim_user.provider_id", "=", providerId)
    .where("scim_user.principal_id", "=", principalId)
    .execute();
  return rows.map((row) => row.display_name);
}

const noAccount = (who: string) =>
  new SsoRefusal(
    "no_account",
    "There is no account here for you yet. Ask whoever looks after this for one.",
    `${who} has no account, and the provider does not create people on first sign-in.`,
  );

async function ensureTenantMember(
  trx: Trx,
  audit: Audit,
  provider: Provider,
  tenantId: string,
  memberId: string,
) {
  const belongs = await trx
    .selectFrom("tenant_member")
    .select(["member_id", "suspended_at"])
    .where("tenant_id", "=", tenantId)
    .where("member_id", "=", memberId)
    .executeTakeFirst();
  if (belongs?.suspended_at) {
    throw new SsoRefusal(
      "disabled",
      "Your access here has been suspended. Ask whoever looks after this.",
      "The member is suspended in this tenant.",
    );
  }
  if (belongs) return;
  if (!provider.provision) {
    throw new SsoRefusal(
      "not_in_tenant",
      "Your account has not been added here. Ask whoever looks after this to add you.",
      "The member exists but does not belong to this tenant, and the provider does not add people on first sign-in.",
    );
  }
  await holdAccount(trx, memberId);
  const hadAPlace = await holdsAnyPlace(trx, memberId);
  await trx
    .insertInto("tenant_member")
    .values({ tenant_id: tenantId, member_id: memberId })
    .execute();
  await audit({
    action: "tenant_member.added",
    targetType: "member",
    targetId: memberId,
    tenantId,
    details: { identityProvider: provider.name },
  });
  await startOverIfUnproved(trx, audit, memberId, hadAPlace);
  await giveRole(trx, audit, provider, tenantId, memberId);
}

/** Gives someone the provider's default role in the tenant the provider is of. */
export async function giveRole(
  trx: Trx,
  audit: Audit,
  provider: Provider,
  tenantId: string | null,
  memberId: string,
) {
  // The instance's provider gives no role, and no provider gives the instance's own: a
  // default role saved before that was refused is left unused.
  if (!provider.defaultRoleId || tenantId === null) return;
  const role = await trx
    .selectFrom("role")
    .select(["id", "name"])
    .where("id", "=", provider.defaultRoleId)
    .executeTakeFirst();
  if (!role || role.name === INSTANCE_ONLY_ROLE) return;
  const held = trx
    .selectFrom("binding")
    .select("id")
    .where("scope_type", "=", "tenant")
    .where("tenant_id", "=", tenantId)
    .where("principal_type", "=", "member")
    .where("principal_id", "=", memberId)
    .where("role_id", "=", role.id);
  if (await held.executeTakeFirst()) return;
  await holdAccount(trx, memberId);
  const id = newId();
  await trx
    .insertInto("binding")
    .values({
      id,
      scope_type: "tenant",
      tenant_id: tenantId,
      workspace_id: null,
      resource_id: null,
      principal_type: "member",
      principal_id: memberId,
      role_id: role.id,
      source_resource_id: null,
    })
    .execute();
  await audit({
    action: "binding.created",
    targetType: "binding",
    targetId: id,
    tenantId: tenantId,
    details: { scope: "tenant", memberId, role: role.name, identityProvider: provider.name },
  });
}

/**
 * Sets membership of every group the provider maps, and of no other. A group
 * nobody mapped is left as people here made it.
 */
export async function syncGroups(
  trx: Trx,
  provider: Provider,
  principalType: "member" | "end_user",
  principalId: string,
  sent: string[],
): Promise<{ added: string[]; removed: string[] }> {
  const forMembers = principalType === "member";
  // A provider reaches only its own tenant: its end users, and the groups the tenant has.
  if (!forMembers) {
    const own =
      provider.tenantId !== null &&
      (await trx
        .selectFrom("end_user")
        .select("id")
        .where("id", "=", principalId)
        .where("tenant_id", "=", provider.tenantId)
        .executeTakeFirst());
    if (!own) return { added: [], removed: [] };
  }
  const maps = await trx
    .selectFrom("identity_group_map")
    .select(["claim_value", "member_group_id", "end_user_group_id"])
    .where("provider_id", "=", provider.id)
    .where((eb) =>
      provider.tenantId === null
        ? eb.val(true)
        : eb.or([
            eb(
              "member_group_id",
              "in",
              eb
                .selectFrom("principal_group")
                .select("id")
                .where("tenant_id", "=", provider.tenantId),
            ),
            eb(
              "end_user_group_id",
              "in",
              eb
                .selectFrom("end_user_group")
                .select("id")
                .where("tenant_id", "=", provider.tenantId),
            ),
          ]),
    )
    .execute();
  const groupOf = (map: (typeof maps)[number]) =>
    (forMembers ? map.member_group_id : map.end_user_group_id) as string | null;
  const mapped = new Set(maps.map(groupOf).filter((id): id is string => id !== null));
  if (mapped.size === 0) return { added: [], removed: [] };
  const values = new Set(sent);
  const wanted = new Set(
    maps
      .filter((map) => map.claim_value === "*" || values.has(map.claim_value))
      .map(groupOf)
      .filter((id): id is string => id !== null),
  );
  const current = new Set(
    forMembers
      ? (
          await trx
            .selectFrom("group_member")
            .select("group_id")
            .where("member_id", "=", principalId)
            .where("group_id", "in", [...mapped])
            .execute()
        ).map((row) => row.group_id)
      : (
          await trx
            .selectFrom("end_user_group_member")
            .select("group_id")
            .where("end_user_id", "=", principalId)
            .where("group_id", "in", [...mapped])
            .execute()
        ).map((row) => row.group_id),
  );
  const added = [...wanted].filter((id) => !current.has(id)).sort();
  const removed = [...current].filter((id) => !wanted.has(id)).sort();
  for (const id of added) {
    if (forMembers) {
      await trx
        .insertInto("group_member")
        .values({ group_id: id, member_id: principalId })
        .execute();
    } else {
      await trx
        .insertInto("end_user_group_member")
        .values({ group_id: id, end_user_id: principalId })
        .execute();
    }
  }
  if (removed.length > 0) {
    // Taking someone out of a group takes what it gave: a change to the tenant's access (#327).
    if (provider.tenantId !== null) await changingAccess(trx, provider.tenantId);
    if (forMembers) {
      await trx
        .deleteFrom("group_member")
        .where("member_id", "=", principalId)
        .where("group_id", "in", removed)
        .execute();
    } else {
      await trx
        .deleteFrom("end_user_group_member")
        .where("end_user_id", "=", principalId)
        .where("group_id", "in", removed)
        .execute();
    }
  }
  const names = await namesOf(trx, forMembers, [...added, ...removed]);
  return {
    added: added.map((id) => names.get(id) ?? id),
    removed: removed.map((id) => names.get(id) ?? id),
  };
}

async function namesOf(trx: Trx, forMembers: boolean, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await trx
    .selectFrom(forMembers ? "principal_group" : "end_user_group")
    .select(["id", "name"])
    .where("id", "in", ids)
    .execute();
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Sets each attribute the provider maps to what it sent, and removes one it no longer sends. */
async function setAttributes(
  trx: Trx,
  provider: Provider,
  userId: string,
  current: unknown,
  sent: Record<string, string>,
) {
  const mapped = Object.keys(provider.config.attributes ?? {});
  if (mapped.length === 0) return;
  const before = (current ?? {}) as Record<string, unknown>;
  const after = { ...before };
  for (const name of mapped) {
    if (sent[name] === undefined) delete after[name];
    else after[name] = sent[name];
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await trx
    .updateTable("end_user")
    .set({ attributes: JSON.stringify(after), updated_at: new Date() })
    .where("id", "=", userId)
    .where("tenant_id", "=", provider.tenantId as string)
    .execute();
}

// ----- Requiring single sign-on -----

/**
 * The provider that makes a member's password no use, if one does: a provider
 * that is required and has proved the email's domain. The people who run the
 * instance keep their passwords, so that a broken provider cannot lock
 * everyone out.
 */
export async function memberPasswordRefusedBy(
  db: Db | Trx,
  rawEmail: string,
): Promise<{ id: string; name: string; tenantId: string | null } | undefined> {
  const email = rawEmail.trim().toLowerCase();
  const domain = domainOfEmail(email);
  if (!domain) return undefined;
  const provider = await db
    .selectFrom("identity_provider")
    .innerJoin("identity_domain", "identity_domain.provider_id", "identity_provider.id")
    .select(["identity_provider.id", "identity_provider.name", "identity_provider.tenant_id"])
    .where("identity_provider.audience", "=", "members")
    .where("identity_provider.enabled", "=", true)
    .where("identity_provider.enforce", "=", true)
    .where("identity_provider.paused", "=", false)
    .where("identity_domain.domain", "=", domain)
    .where("identity_domain.verified_at", "is not", null)
    .executeTakeFirst();
  if (!provider) return undefined;
  const person = await db
    .selectFrom("member")
    .select("id")
    .where("email", "=", email)
    .executeTakeFirst();
  // Only an enabled operator admin keeps a password: any other role bound at the instance does not.
  if (person && (await isOperator(db, person.id))) return undefined;
  return { id: provider.id, name: provider.name, tenantId: provider.tenant_id };
}

/**
 * The same for an end user of a tenant. A required provider with proved
 * domains covers the emails in them. One with none covers everybody.
 */
export async function endUserPasswordRefusedBy(
  db: Db | Trx,
  tenantId: string,
  rawEmail: string,
): Promise<{ id: string; name: string } | undefined> {
  const providers = await db
    .selectFrom("identity_provider")
    .select(["id", "name"])
    .where("tenant_id", "=", tenantId)
    .where("audience", "=", "end_users")
    .where("enabled", "=", true)
    .where("enforce", "=", true)
    .where("paused", "=", false)
    .execute();
  const domain = domainOfEmail(rawEmail.trim().toLowerCase());
  for (const provider of providers) {
    const domains = await provedDomains(db, provider.id);
    if (domains.size === 0 || (domain !== undefined && domains.has(domain))) return provider;
  }
  return undefined;
}

/** The providers a member with this email can sign in through. */
export async function memberProvidersFor(db: Db | Trx, rawEmail: string) {
  const domain = domainOfEmail(rawEmail.trim().toLowerCase());
  if (!domain) return [];
  return db
    .selectFrom("identity_provider")
    .innerJoin("identity_domain", "identity_domain.provider_id", "identity_provider.id")
    .select(["identity_provider.id", "identity_provider.name"])
    .where("identity_provider.audience", "=", "members")
    .where("identity_provider.enabled", "=", true)
    .where("identity_provider.paused", "=", false)
    .where("identity_domain.domain", "=", domain)
    .where("identity_domain.verified_at", "is not", null)
    .execute();
}

/** Refuses a password for an end user their tenant requires single sign-on of, and records it. */
export async function requireEndUserPasswordAllowed(
  db: Db,
  tenantId: string,
  email: string,
  actor: Actor,
): Promise<void> {
  const provider = await endUserPasswordRefusedBy(db, tenantId, email);
  if (!provider) return;
  await writeAudit(db, actor, {
    action: "sso.password_refused",
    targetType: "identity_provider",
    targetId: provider.id,
    tenantId,
    details: { identityProvider: provider.name, email: email.trim().toLowerCase() },
  });
  throw new HttpError(
    403,
    "sso_required",
    `Sign in with ${provider.name}. Passwords are turned off here.`,
  );
}
