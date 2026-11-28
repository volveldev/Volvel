import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { newId, sql } from "@volvel/db";
import { Type } from "typebox";
import type { Trx } from "../kernel/audit.js";
import { badRequest, conflict, notFound } from "../kernel/errors.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { listOf } from "../pagination.js";
import { ApiKey, insertApiKey, NewApiKey, toApiKey } from "./identity.js";
import { Id, iso, isoOrNull, NoContent, NullableTime, Time } from "./shared.js";

/**
 * Service accounts of the instance (#36): a key that is not a person, made by an operator, holding
 * roles at the instance. Reads need `instance:read`; every change needs `binding:write`, which only
 * operators hold (an instance account is refused it, so a key never makes keys or power).
 */
const ROLES = ["instance_reader", "instance_operator"] as const;
type InstanceRole = (typeof ROLES)[number];
const RoleName = Type.Union([Type.Literal("instance_reader"), Type.Literal("instance_operator")], {
  description: "The built-in role the account holds at the instance.",
});
const DESCRIPTION_MAX = 500;
const Name = Type.String({ minLength: 1, maxLength: 63 });
/** An instance key always ends: 90 days when no date is given, 365 days at most. */
const DEFAULT_KEY_DAYS = 90;
const MAX_KEY_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

const InstanceAccount = Type.Object({
  id: Id,
  name: Type.String(),
  description: Type.String(),
  role: Type.Union([RoleName, Type.Null()], {
    description: "The role it holds at the instance. Null if none is left.",
  }),
  disabled: Type.Boolean({ description: "Turned off: none of its keys works." }),
  createdAt: Time,
  keys: Type.Integer({ minimum: 0, description: "Its keys that are not revoked or expired." }),
  lastUsedAt: NullableTime,
  tenants: Type.Integer({
    minimum: 0,
    description: "How many tenants have bound it to a role (their consent).",
  }),
});
const Ref = Type.Object({ id: Id, slug: Type.String(), name: Type.String() });
const InstanceAccountDetail = Type.Object({
  ...InstanceAccount.properties,
  bindings: Type.Array(
    Type.Object({
      tenant: Ref,
      workspace: Type.Union([Type.Object({ id: Id, slug: Type.String() }), Type.Null()]),
      role: Type.Object({ id: Id, name: Type.String() }),
    }),
    { description: "What tenants have bound it to: their standing consent." },
  ),
  grants: Type.Array(
    Type.Object({
      id: Id,
      tenant: Ref,
      role: Type.String(),
      reason: Type.String(),
      expiresAt: Time,
    }),
    { description: "Operator access grants open for it now." },
  ),
});
const AccountParams = Type.Object({ id: Id });

export function instanceAccountRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;

    const roleId = async (trx: Trx | typeof db, name: InstanceRole) =>
      (
        await trx
          .selectFrom("role")
          .select("id")
          .where("name", "=", name)
          .where("builtin", "=", true)
          .executeTakeFirstOrThrow()
      ).id;

    async function summaries(id?: string) {
      let q = db
        .selectFrom("service_account as sa")
        .select([
          "sa.id",
          "sa.name",
          "sa.description",
          "sa.created_at",
          "sa.disabled_at",
          sql<string | null>`(
            select r.name from binding b join role r on r.id = b.role_id
            where b.principal_type = 'service_account' and b.principal_id = sa.id
              and b.scope_type = 'instance' and r.name in ('instance_reader', 'instance_operator')
            limit 1)`.as("role"),
          sql<number>`(
            select count(*)::int from api_key k
            where k.owner_type = 'service_account' and k.owner_id = sa.id
              and k.revoked_at is null and (k.expires_at is null or k.expires_at > now()))`.as(
            "keys",
          ),
          sql<Date | null>`(
            select max(k.last_used_at) from api_key k
            where k.owner_type = 'service_account' and k.owner_id = sa.id)`.as("last_used_at"),
          sql<number>`(
            select count(distinct b.tenant_id)::int from binding b
            where b.principal_type = 'service_account' and b.principal_id = sa.id
              and b.tenant_id is not null)`.as("tenants"),
        ])
        .where("sa.tenant_id", "is", null);
      if (id) q = q.where("sa.id", "=", id);
      const rows = await q.orderBy("sa.name").execute();
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        role: row.role as InstanceRole | null,
        disabled: row.disabled_at !== null,
        createdAt: iso(row.created_at),
        keys: Number(row.keys),
        lastUsedAt: isoOrNull(row.last_used_at),
        tenants: Number(row.tenants),
      }));
    }

    const requireAccount = async (id: string) => {
      const [one] = await summaries(id);
      if (!one) throw notFound("The service account");
      return one;
    };

    /** The account is one of the instance's, inside the transaction. */
    const lockAccount = async (trx: Trx, id: string) => {
      const row = await trx
        .selectFrom("service_account")
        .select(["id", "name"])
        .where("id", "=", id)
        .where("tenant_id", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw notFound("The service account");
      return row;
    };

    const nameFree = async (trx: Trx, name: string, except?: string) => {
      let q = trx
        .selectFrom("service_account")
        .select("id")
        .where("tenant_id", "is", null)
        .where("name", "=", name);
      if (except) q = q.where("id", "!=", except);
      if (await q.executeTakeFirst()) {
        throw conflict(`An instance service account named "${name}" already exists.`);
      }
    };

    const setRole = async (trx: Trx, id: string, role: InstanceRole) => {
      await trx
        .deleteFrom("binding")
        .where("principal_type", "=", "service_account")
        .where("principal_id", "=", id)
        .where("scope_type", "=", "instance")
        .execute();
      await trx
        .insertInto("binding")
        .values({
          id: newId(),
          scope_type: "instance",
          tenant_id: null,
          workspace_id: null,
          resource_id: null,
          principal_type: "service_account",
          principal_id: id,
          role_id: await roleId(trx, role),
          source_resource_id: null,
        })
        .execute();
    };

    app.get(
      "/instance/service-accounts",
      {
        config: { access: access.instance("instance:read") },
        schema: {
          summary: "Service accounts of the instance",
          description:
            "The accounts operators made for programs that work at the instance: a monitor, a pipeline, an agent. " +
            "Each holds one built-in role at the instance, has its own API keys, and can be turned off.",
          tags: ["identity"],
          response: { 200: listOf(InstanceAccount) },
        },
      },
      async () => ({ items: await summaries() }),
    );

    app.post(
      "/instance/service-accounts",
      {
        config: { access: access.instance("binding:write") },
        schema: {
          summary: "Make a service account of the instance",
          description:
            "Holds the role at the instance, and nothing inside a tenant: it gets into a tenant by an operator's " +
            "access grant for it, or by the tenant binding it. It never signs in to the console, and can never " +
            "make keys, roles, bindings, members, accounts or grants. Audited.",
          tags: ["identity"],
          body: Type.Object({
            name: Name,
            description: Type.Optional(Type.String({ maxLength: DESCRIPTION_MAX })),
            role: RoleName,
          }),
          response: { 201: InstanceAccount },
        },
      },
      async ({ ctx, body }, reply) => {
        const name = body.name.trim();
        if (!name) throw badRequest("The name cannot be empty.");
        const id = newId();
        await ctx.mutate(async (trx, audit) => {
          await nameFree(trx, name);
          await trx
            .insertInto("service_account")
            .values({
              id,
              tenant_id: null,
              name,
              description: body.description?.trim() ?? "",
              disabled_at: null,
            })
            .execute();
          await setRole(trx, id, body.role);
          await audit({
            action: "service_account.created",
            targetType: "service_account",
            targetId: id,
            details: { scope: "instance", name, role: body.role },
          });
        });
        return reply.code(201).send(await requireAccount(id));
      },
    );

    app.get(
      "/instance/service-accounts/:id",
      {
        config: { access: access.instance("instance:read") },
        schema: {
          summary: "A service account of the instance",
          description:
            "With the tenants that have bound it to a role (their consent), and the operator access grants open for it.",
          tags: ["identity"],
          params: AccountParams,
          response: { 200: InstanceAccountDetail },
        },
      },
      async ({ params }) => {
        const account = await requireAccount(params.id);
        const bindings = await db
          .selectFrom("binding")
          .innerJoin("tenant", "tenant.id", "binding.tenant_id")
          .innerJoin("role", "role.id", "binding.role_id")
          .leftJoin("workspace", "workspace.id", "binding.workspace_id")
          .select([
            "tenant.id as tenant_id",
            "tenant.slug as tenant_slug",
            "tenant.name as tenant_name",
            "workspace.id as workspace_id",
            "workspace.slug as workspace_slug",
            "role.id as role_id",
            "role.name as role_name",
          ])
          .where("binding.principal_type", "=", "service_account")
          .where("binding.principal_id", "=", params.id)
          .orderBy("tenant.slug")
          .orderBy("binding.id")
          .execute();
        const grants = await db
          .selectFrom("access_grant")
          .innerJoin("tenant", "tenant.id", "access_grant.tenant_id")
          .innerJoin("role", "role.id", "access_grant.role_id")
          .select([
            "access_grant.id",
            "access_grant.reason",
            "access_grant.expires_at",
            "tenant.id as tenant_id",
            "tenant.slug as tenant_slug",
            "tenant.name as tenant_name",
            "role.name as role_name",
          ])
          .where("access_grant.service_account_id", "=", params.id)
          .where("access_grant.revoked_at", "is", null)
          .where("access_grant.expires_at", ">", new Date())
          .orderBy("access_grant.expires_at")
          .execute();
        return {
          ...account,
          bindings: bindings.map((row) => ({
            tenant: { id: row.tenant_id, slug: row.tenant_slug, name: row.tenant_name },
            workspace:
              row.workspace_id && row.workspace_slug
                ? { id: row.workspace_id, slug: row.workspace_slug }
                : null,
            role: { id: row.role_id, name: row.role_name },
          })),
          grants: grants.map((row) => ({
            id: row.id,
            tenant: { id: row.tenant_id, slug: row.tenant_slug, name: row.tenant_name },
            role: row.role_name,
            reason: row.reason,
            expiresAt: iso(row.expires_at),
          })),
        };
      },
    );

    app.patch(
      "/instance/service-accounts/:id",
      {
        config: { access: access.instance("binding:write") },
        schema: {
          summary: "Change a service account of the instance",
          description:
            "Its name, what it is for, its role at the instance, or whether it is turned off. Turned off, none of " +
            "its keys works and nothing it holds counts; turned on again, they do. Audited.",
          tags: ["identity"],
          params: AccountParams,
          body: Type.Object({
            name: Type.Optional(Name),
            description: Type.Optional(Type.String({ maxLength: DESCRIPTION_MAX })),
            role: Type.Optional(RoleName),
            disabled: Type.Optional(Type.Boolean()),
          }),
          response: { 200: InstanceAccount },
        },
      },
      async ({ ctx, params, body }) => {
        await ctx.mutate(async (trx, audit) => {
          const now = await lockAccount(trx, params.id);
          const name = body.name?.trim();
          if (body.name !== undefined && !name) throw badRequest("The name cannot be empty.");
          if (name) await nameFree(trx, name, params.id);
          const set: {
            name?: string;
            description?: string;
            disabled_at?: Date | null;
          } = {};
          if (name) set.name = name;
          if (body.description !== undefined) set.description = body.description.trim();
          if (body.disabled !== undefined) set.disabled_at = body.disabled ? new Date() : null;
          if (Object.keys(set).length > 0) {
            await trx.updateTable("service_account").set(set).where("id", "=", params.id).execute();
          }
          if (body.role) await setRole(trx, params.id, body.role);
          await audit({
            action: "service_account.updated",
            targetType: "service_account",
            targetId: params.id,
            details: {
              scope: "instance",
              name: name ?? now.name,
              ...(name && name !== now.name ? { was: now.name } : {}),
              ...(body.role ? { role: body.role } : {}),
              ...(body.disabled !== undefined ? { disabled: body.disabled } : {}),
            },
          });
        });
        return requireAccount(params.id);
      },
    );

    app.delete(
      "/instance/service-accounts/:id",
      {
        config: { access: access.instance("binding:write") },
        schema: {
          summary: "Delete a service account of the instance",
          description:
            "Removes its keys, its roles at the instance and in tenants, its access grants, and the account. Audited.",
          tags: ["identity"],
          params: AccountParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate(async (trx, audit) => {
          const now = await lockAccount(trx, params.id);
          await trx
            .deleteFrom("api_key")
            .where("owner_type", "=", "service_account")
            .where("owner_id", "=", params.id)
            .execute();
          await trx
            .deleteFrom("binding")
            .where("principal_type", "=", "service_account")
            .where("principal_id", "=", params.id)
            .execute();
          await trx
            .deleteFrom("access_grant")
            .where("service_account_id", "=", params.id)
            .execute();
          await trx.deleteFrom("service_account").where("id", "=", params.id).execute();
          await audit({
            action: "service_account.deleted",
            targetType: "service_account",
            targetId: params.id,
            details: { scope: "instance", name: now.name },
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.get(
      "/instance/service-accounts/:id/api-keys",
      {
        config: { access: access.instance("instance:read") },
        schema: {
          summary: "API keys of a service account of the instance",
          description:
            "A key's full value is shown once, when it is made, and is not in this list.",
          tags: ["identity"],
          params: AccountParams,
          response: { 200: listOf(ApiKey) },
        },
      },
      async ({ params }) => {
        await requireAccount(params.id);
        const rows = await db
          .selectFrom("api_key")
          .selectAll()
          .where("owner_type", "=", "service_account")
          .where("owner_id", "=", params.id)
          .orderBy("id")
          .execute();
        return { items: rows.map(toApiKey) };
      },
    );

    app.post(
      "/instance/service-accounts/:id/api-keys",
      {
        config: { access: access.instance("binding:write") },
        schema: {
          summary: "Make an API key for a service account of the instance",
          description:
            `An instance key always ends: ${DEFAULT_KEY_DAYS} days from now when \`expiresAt\` is not given, ` +
            `and at most ${MAX_KEY_DAYS} days. Its value is in the answer and is never shown again. Audited.`,
          tags: ["identity"],
          params: AccountParams,
          body: Type.Object({
            name: Type.String({ minLength: 1, maxLength: 200 }),
            expiresAt: Type.Optional(Time),
          }),
          response: { 201: NewApiKey },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const now = Date.now();
        const expiresAt = body.expiresAt
          ? new Date(body.expiresAt)
          : new Date(now + DEFAULT_KEY_DAYS * DAY_MS);
        if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now) {
          throw badRequest("expiresAt must be in the future.");
        }
        if (expiresAt.getTime() > now + MAX_KEY_DAYS * DAY_MS) {
          throw badRequest(`An instance key lasts ${MAX_KEY_DAYS} days at most.`);
        }
        const created = await ctx.mutate(async (trx, audit) => {
          await lockAccount(trx, params.id);
          const key = await insertApiKey(
            trx,
            { type: "service_account", id: params.id },
            { name: body.name, expiresAt: expiresAt.toISOString() },
            ctx.principal.type === "member" ? ctx.principal.id : null,
          );
          await audit({
            action: "api_key.created",
            targetType: "api_key",
            targetId: key.id,
            details: {
              scope: "instance",
              name: key.name,
              ownerType: "service_account",
              ownerId: params.id,
            },
          });
          return key;
        });
        return reply.code(201).send(created);
      },
    );

    app.delete(
      "/instance/service-accounts/:id/api-keys/:keyId",
      {
        config: { access: access.instance("binding:write") },
        schema: {
          summary: "Revoke an API key of a service account of the instance",
          description: "The key stops working. Audited.",
          tags: ["identity"],
          params: Type.Object({ id: Id, keyId: Id }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate(async (trx, audit) => {
          await lockAccount(trx, params.id);
          const revoked = await trx
            .updateTable("api_key")
            .set({ revoked_at: new Date() })
            .where("id", "=", params.keyId)
            .where("owner_type", "=", "service_account")
            .where("owner_id", "=", params.id)
            .where("revoked_at", "is", null)
            .returning("id")
            .executeTakeFirst();
          if (!revoked) throw notFound("The API key");
          await audit({
            action: "api_key.revoked",
            targetType: "api_key",
            targetId: params.keyId,
            details: { scope: "instance", ownerType: "service_account", ownerId: params.id },
          });
        });
        return reply.code(204).send(null);
      },
    );
  };
}
