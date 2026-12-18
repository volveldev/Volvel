import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type DataLocation, newId, sql } from "@volvel/db";
import { ACCESS_DESCRIPTION_MAX } from "@volvel/manifest";
import { rank } from "@volvel/markup/fuzzy";
import { Type } from "typebox";
import { MIN_PASSWORD_LENGTH, RETENTION_BOUNDS } from "../config.js";
import { endSessions, isOperator, keepingAnAdmin } from "../kernel/administer.js";
import { SYSTEM } from "../kernel/audit.js";
import { badRequest, conflict, forbiddenBecause, notFound } from "../kernel/errors.js";
import { requireToHandOver } from "../kernel/grant-limits.js";
import { access, reachedFromInside } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { createMember } from "../kernel/members.js";
import { effectivePolicy } from "../kernel/retention.js";
import {
  endPasswordLinks,
  holdAccount,
  holdsAnyPlace,
  startOverIfUnproved,
  stripIfNoMembership,
} from "../kernel/sign-ins.js";
import { accessResource, freeKey, releaseOne } from "../kernel/tenant/releases.js";
import {
  afterName,
  listOf,
  NamedListQuery,
  nameKey,
  nearSearch,
  pageOf,
  SEARCH_CANDIDATES,
  SearchPageQuery,
  searchPage,
} from "../pagination.js";
import {
  ApiKey,
  insertApiKey,
  Member,
  NewApiKey,
  NewApiKeyBody,
  toApiKey,
  toMember,
} from "./identity.js";
import { insertBinding } from "./permissions.js";
import {
  Id,
  iso,
  Name,
  NoContent,
  pageArgs,
  Slug,
  TenantParams,
  Time,
  toPage,
  Waiting,
  waiting,
} from "./shared.js";

const Tenant = Type.Object({
  id: Id,
  slug: Type.String(),
  name: Type.String(),
  dataLocation: Type.Union([Type.String(), Type.Null()], {
    description:
      "The dedicated database that holds this tenant's custom tables, or null for Volvel's own database.",
  }),
  managedWorkers: Type.Boolean({
    description:
      "Whether the instance starts workers for this tenant. False when the tenant runs everything on workers of its own.",
  }),
  managedWorkersLocked: Type.Boolean({
    description:
      "True when an operator turned managed workers off. Then only an operator can turn them on again.",
  }),
  consoleCode: Type.Boolean({
    description:
      "Whether people with `code:write` may write code in the console (scripts, connectors, trigger sources). False: code is deployed from the tenant's repository. A tenant admin or an operator can change it.",
  }),
  assistantBlocked: Type.Boolean({
    description:
      "True when an operator turned the assistant off for this tenant. Only an operator turns it on again.",
  }),
  assistantOffByInstance: Type.Boolean({
    description:
      "True when `ASSISTANT_OFF` is set where the instance runs: the assistant is off for every tenant.",
  }),
  createdAt: Time,
});
const toTenant = (
  row: {
    id: string;
    slug: string;
    name: string;
    data_location: DataLocation;
    managed_workers: boolean;
    managed_workers_locked?: boolean;
    console_code?: boolean;
    assistant_blocked?: boolean;
    created_at: Date;
  },
  assistantOff = false,
) => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  dataLocation: row.data_location.kind === "dedicated" ? row.data_location.ref : null,
  managedWorkers: row.managed_workers,
  managedWorkersLocked: row.managed_workers_locked ?? false,
  consoleCode: row.console_code ?? true,
  assistantBlocked: row.assistant_blocked ?? false,
  assistantOffByInstance: assistantOff,
  createdAt: iso(row.created_at),
});

const Group = Type.Object({
  id: Id,
  tenantId: Id,
  key: Type.String({
    description: "What code and a repository name it by. It never changes.",
  }),
  name: Type.String({ description: "What people read. It can change." }),
  description: Type.String(),
  managedBy: Type.String({
    description:
      "`provider` for one an identity provider made by pushing it, `release` when an access change made it.",
  }),
  signInValues: Type.Array(Type.String(), {
    description:
      "What a person's sign-in says that puts them in this group (`membership.sso.values`). Filled by the identity provider's sign-in, not by hand.",
  }),
  createdAt: Time,
});
const SignInValues = Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 50 });
const toGroup = (row: {
  id: string;
  tenant_id: string;
  key: string;
  name: string;
  description?: string;
  managed_by: string;
  sso_values?: string[];
  created_at: Date;
}) => ({
  id: row.id,
  tenantId: row.tenant_id,
  key: row.key,
  name: row.name,
  description: row.description ?? "",
  managedBy: row.managed_by,
  signInValues: [...(row.sso_values ?? [])].sort(),
  createdAt: iso(row.created_at),
});

const ServiceAccount = Type.Object({
  ...Group.properties,
  description: Type.String({ description: 'What it is for, in a sentence: "deploys from CI".' }),
});
/** A tenant's service account: its routes only ever read the tenant's own, whose tenant is set. */
const toServiceAccount = (
  row: Parameters<typeof toGroup>[0] extends infer R
    ? Omit<R, "tenant_id"> & { tenant_id: string | null }
    : never,
) => toGroup({ ...row, tenant_id: row.tenant_id as string } as Parameters<typeof toGroup>[0]);

const GroupParams = Type.Object({ t: Id, g: Id });
const GroupMemberParams = Type.Object({ t: Id, g: Id, memberId: Id });

export function tenantRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;

    // ----- Tenants -----

    app.get(
      "/tenants",
      {
        config: { access: access.signedInOrKey },
        schema: {
          summary: "Tenants the caller can see",
          description:
            "Every tenant for an operator. Otherwise the tenants the caller belongs to; a service account's key sees its own tenant, so that a command by slug can find it.",
          tags: ["tenancy"],
          querystring: Type.Object({
            ...SearchPageQuery.properties,
            dataLocation: Type.Optional(
              Type.String({
                description: "Only the tenants that keep their tables in this database location.",
              }),
            ),
          }),
          response: {
            200: pageOf(
              Type.Object({
                ...Tenant.properties,
                workspaceCount: Type.Integer({ minimum: 0 }),
                mayRename: Type.Boolean({
                  description: "Whether the caller may change this tenant (its name and settings).",
                }),
              }),
            ),
          },
        },
      },
      async ({ ctx, query }) => {
        const args = pageArgs(query);
        const { principal } = ctx;
        let select = db
          .selectFrom("tenant")
          .select([
            "id",
            "slug",
            "name",
            "data_location",
            "managed_workers",
            "managed_workers_locked",
            "console_code",
            "assistant_blocked",
            "created_at",
          ]);
        if (!(await ctx.allowed("tenant:read", {}))) {
          select =
            principal.type === "member"
              ? select.where("id", "in", (eb) =>
                  eb
                    .selectFrom("tenant_member")
                    .select("tenant_id")
                    .where("member_id", "=", principal.id as string)
                    // Nothing in a tenant a member is suspended in would open, so it is not listed.
                    .where("suspended_at", "is", null),
                )
              : select.where("id", "=", principal.tenantId as string);
        }
        if (query.dataLocation !== undefined) {
          select = select.where(sql<boolean>`data_location ->> 'ref' = ${query.dataLocation}`);
        }
        // A search is narrowed in SQL, then ranked as the console matches, and paged in that order.
        let found:
          | { rows: Awaited<ReturnType<typeof select.execute>>; key: () => string }
          | undefined;
        if (query.search) {
          const near = nearSearch(query.search, ["name", "slug"]);
          const candidates = await select
            .where(near.where)
            .orderBy(near.closeness, "desc")
            .orderBy("id")
            .limit(SEARCH_CANDIDATES)
            .execute();
          found = searchPage(candidates, query.search, ["name", "slug"], args);
        } else if (args.after) select = select.where("id", ">", args.after);
        const rows =
          found?.rows ??
          (await select
            .orderBy("id")
            .limit(args.limit + 1)
            .execute());
        const counts =
          rows.length === 0
            ? []
            : await db
                .selectFrom("workspace")
                .select(["tenant_id", (eb) => eb.fn.countAll<string>().as("count")])
                .where(
                  "tenant_id",
                  "in",
                  rows.map((row) => row.id),
                )
                .groupBy("tenant_id")
                .execute();
        const shown = rows.slice(0, args.limit);
        const may = await ctx.allowedMany(
          "tenant:write",
          shown.map((row) => ({ tenantId: row.id, orInstance: true })),
        );
        const mayRename = new Map(shown.map((row, index) => [row.id, may[index] === true]));
        return toPage(rows, args, found?.key ?? ((row) => row.id), (row) => ({
          ...toTenant(row, kernel.config.limits.assistantOff),
          workspaceCount: Number(counts.find((one) => one.tenant_id === row.id)?.count ?? 0),
          mayRename: mayRename.get(row.id) ?? false,
        }));
      },
    );

    app.post(
      "/tenants",
      {
        config: { access: access.instance("tenant:write") },
        schema: {
          summary: "Create a tenant",
          description: "Makes a tenant. Audited at the instance.",
          tags: ["tenancy"],
          body: Type.Object({
            slug: Slug,
            name: Name,
            dataLocation: Type.Optional(
              Type.String({
                description:
                  "The name of a registered dedicated database for this tenant's custom tables. " +
                  "It is chosen once: moving a tenant later is an export and an import.",
              }),
            ),
            addCreator: Type.Optional(
              Type.Boolean({
                description:
                  "Makes the member creating the tenant a member of it, holding `tenant_admin`, " +
                  "in the same change. Without it, an operator sees inside only through an access grant.",
              }),
            ),
          }),
          response: { 201: Tenant },
        },
      },
      async ({ ctx, body }, reply) => {
        // Only a person can be made the tenant's first member.
        const creator = body.addCreator ? ctx.memberId : undefined;
        const tenant = await ctx.mutate(async (trx, audit) => {
          if (body.dataLocation !== undefined) {
            const known = await trx
              .selectFrom("database_location")
              .select("name")
              .where("name", "=", body.dataLocation)
              .executeTakeFirst();
            if (!known) {
              throw badRequest("The tenant cannot be created.", [
                {
                  path: "/body/dataLocation",
                  message: `no database location is registered as "${body.dataLocation}"`,
                },
              ]);
            }
          }
          const row = await trx
            .insertInto("tenant")
            .values({
              id: newId(),
              slug: body.slug,
              name: body.name,
              ...(body.dataLocation !== undefined
                ? { data_location: JSON.stringify({ kind: "dedicated", ref: body.dataLocation }) }
                : {}),
            })
            .returning([
              "id",
              "slug",
              "name",
              "data_location",
              "managed_workers",
              "managed_workers_locked",
              "console_code",
              "assistant_blocked",
              "created_at",
            ])
            .executeTakeFirstOrThrow();
          // The tenant's own log starts with its creation.
          await audit({
            action: "tenant.created",
            targetType: "tenant",
            targetId: row.id,
            tenantId: row.id,
            details: { slug: row.slug, name: row.name, dataLocation: body.dataLocation ?? null },
          });
          if (creator) {
            await holdAccount(trx, creator);
            await trx
              .insertInto("tenant_member")
              .values({ tenant_id: row.id, member_id: creator })
              .execute();
            // A new place: password links made for the account as it stood before end.
            await endPasswordLinks(trx, creator);
            await audit({
              action: "tenant_member.added",
              targetType: "member",
              targetId: creator,
              tenantId: row.id,
              details: { asCreator: true },
            });
            const admin = await trx
              .selectFrom("role")
              .select("id")
              .where("name", "=", "tenant_admin")
              .where("builtin", "=", true)
              .executeTakeFirstOrThrow();
            await insertBinding(trx, audit, row.id, SYSTEM, {
              principalType: "member",
              principalId: creator,
              roleId: admin.id,
              workspaceId: null,
              resourceId: null,
            });
          }
          return row;
        });
        return reply.code(201).send(toTenant(tenant, kernel.config.limits.assistantOff));
      },
    );

    app.get(
      "/tenants/:t",
      {
        config: { access: reachedFromInside(access.tenantOrInstance("tenant:read")) },
        schema: {
          summary: "One tenant",
          description:
            "The tenant's name, its slug and its settings. Someone whose only grants are on resources inside it is answered the name and slug, with the settings at their defaults.",
          tags: ["tenancy"],
          params: TenantParams,
          response: {
            200: Type.Object({
              ...Tenant.properties,
              mayRename: Type.Boolean({
                description: "Whether the caller may change this tenant (its name and settings).",
              }),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const row = await db
          .selectFrom("tenant")
          .select([
            "id",
            "slug",
            "name",
            "data_location",
            "managed_workers",
            "managed_workers_locked",
            "console_code",
            "assistant_blocked",
            "created_at",
          ])
          .where("id", "=", params.t)
          .executeTakeFirstOrThrow();
        const whole = toTenant(row, kernel.config.limits.assistantOff);
        if (ctx.insideOnly) {
          return {
            ...whole,
            dataLocation: null,
            managedWorkers: false,
            managedWorkersLocked: false,
            consoleCode: true,
            assistantBlocked: false,
            assistantOffByInstance: false,
            mayRename: false,
          };
        }
        return {
          ...whole,
          mayRename: await ctx.allowed("tenant:write", { tenantId: params.t, orInstance: true }),
        };
      },
    );

    app.patch(
      "/tenants/:t",
      {
        config: { access: access.tenantOrInstance("tenant:write") },
        schema: {
          summary:
            "Rename a tenant, say whether the instance runs workers for it, whether code may be written in the console, or whether it may use the assistant",
          description: "Any field may be sent alone. Audited.",
          tags: ["tenancy"],
          params: TenantParams,
          body: Type.Object({
            name: Type.Optional(Name),
            managedWorkers: Type.Optional(Type.Boolean()),
            consoleCode: Type.Optional(
              Type.Boolean({
                description:
                  "False refuses saving and testing code in the console for this tenant (`console_code_off`). Code deployed from a repository is not affected.",
              }),
            ),
            assistantBlocked: Type.Optional(
              Type.Boolean({
                description:
                  "True turns the assistant off for this tenant, whatever its settings say. Only an operator of the instance can change it.",
              }),
            ),
          }),
          response: { 200: Tenant },
        },
      },
      async ({ ctx, params, body }) => {
        if (
          body.name === undefined &&
          body.managedWorkers === undefined &&
          body.consoleCode === undefined &&
          body.assistantBlocked === undefined
        ) {
          throw badRequest("Send a name, managedWorkers, consoleCode, or assistantBlocked.");
        }
        const operator =
          ctx.principal.type === "member" &&
          ctx.principal.id !== null &&
          (await isOperator(db, ctx.principal.id));
        if (body.assistantBlocked !== undefined && !operator) {
          throw forbiddenBecause("Only an operator of this instance can change this.");
        }
        const row = await ctx.mutate(async (trx, audit) => {
          if (body.managedWorkers === true && !operator) {
            const held = await trx
              .selectFrom("tenant")
              .select("managed_workers_locked")
              .where("id", "=", params.t)
              .executeTakeFirstOrThrow();
            if (held.managed_workers_locked) {
              throw forbiddenBecause(
                "An operator of this instance turned this off. Only an operator can turn it on again.",
              );
            }
          }
          const updated = await trx
            .updateTable("tenant")
            .set({
              ...(body.name !== undefined ? { name: body.name } : {}),
              ...(body.consoleCode !== undefined ? { console_code: body.consoleCode } : {}),
              ...(body.assistantBlocked !== undefined
                ? { assistant_blocked: body.assistantBlocked }
                : {}),
              ...(body.managedWorkers !== undefined
                ? {
                    managed_workers: body.managedWorkers,
                    // An operator's off is kept for operators. What a tenant admin does with it
                    // changes nothing about whose it is: they may only turn it off again.
                    ...(operator ? { managed_workers_locked: body.managedWorkers === false } : {}),
                  }
                : {}),
            })
            .where("id", "=", params.t)
            .returning([
              "id",
              "slug",
              "name",
              "data_location",
              "managed_workers",
              "managed_workers_locked",
              "console_code",
              "assistant_blocked",
              "created_at",
            ])
            .executeTakeFirstOrThrow();
          await audit({
            action: "tenant.updated",
            targetType: "tenant",
            targetId: params.t,
            tenantId: params.t,
            details: {
              name: updated.name,
              managedWorkers: updated.managed_workers,
              consoleCode: updated.console_code,
              ...(body.assistantBlocked !== undefined
                ? { assistantBlocked: updated.assistant_blocked }
                : {}),
            },
          });
          return updated;
        });
        return toTenant(row, kernel.config.limits.assistantOff);
      },
    );

    // ----- How long the tenant's history is kept -----

    const Days = (bounds: { min: number; max: number }, about: string) =>
      Type.Union([Type.Integer({ minimum: bounds.min, maximum: bounds.max }), Type.Null()], {
        description: `${about} From ${bounds.min} to ${bounds.max} days. Null takes the instance's default.`,
      });
    const RetentionFields = {
      runsDays: Days(
        RETENTION_BOUNDS.runsDays,
        "Script and flow runs, with their logs, after they end.",
      ),
      eventsDays: Days(RETENTION_BOUNDS.eventsDays, "Published events."),
      refusalsDays: Days(
        RETENTION_BOUNDS.refusalsDays,
        "Refused webhook requests and SCIM pushes.",
      ),
      auditDays: Days(
        RETENTION_BOUNDS.auditDays,
        "The audit log, and the files that rows replaced or were deleted with. Both go when older.",
      ),
      figuresDays: Days(
        RETENTION_BOUNDS.figuresDays,
        "Runs, waits, requests and refusals counted every five minutes.",
      ),
      assistantDays: Days(
        RETENTION_BOUNDS.assistantDays,
        "People's conversations with the assistant, after their last message. A whole conversation goes at once.",
      ),
    };
    const PolicyDays = Type.Object({
      runsDays: Type.Integer(),
      eventsDays: Type.Integer(),
      refusalsDays: Type.Integer(),
      auditDays: Type.Integer(),
      figuresDays: Type.Integer(),
      assistantDays: Type.Integer(),
    });
    const Retention = Type.Object({
      ...RetentionFields,
      effective: PolicyDays,
      defaults: PolicyDays,
      bounds: Type.Object(
        Object.fromEntries(
          Object.keys(RETENTION_BOUNDS).map((key) => [
            key,
            Type.Object({ min: Type.Integer(), max: Type.Integer() }),
          ]),
        ),
      ),
    });
    const retentionOf = async (tenantId: string) => {
      const row = await db
        .selectFrom("tenant_retention")
        .selectAll()
        .where("tenant_id", "=", tenantId)
        .executeTakeFirst();
      return {
        runsDays: row?.runs_days ?? null,
        eventsDays: row?.events_days ?? null,
        refusalsDays: row?.refusals_days ?? null,
        auditDays: row?.audit_days ?? null,
        figuresDays: row?.figures_days ?? null,
        assistantDays: row?.assistant_days ?? null,
        effective: await effectivePolicy(kernel, tenantId),
        defaults: kernel.config.retention,
        bounds: RETENTION_BOUNDS,
      };
    };

    app.get(
      "/tenants/:t/retention",
      {
        config: { access: access.tenantOrInstance("tenant:read") },
        schema: {
          summary: "How long the tenant's history is kept",
          description:
            "Each kind is the tenant's own number of days, or null for the instance's default. " +
            "`effective` is what applies.",
          tags: ["tenancy"],
          params: TenantParams,
          response: { 200: Retention },
        },
      },
      async ({ params }) => retentionOf(params.t),
    );

    app.put(
      "/tenants/:t/retention",
      {
        config: { access: access.tenantOrInstance("tenant:write") },
        schema: {
          summary: "Say how long the tenant's history is kept",
          description:
            "Only the kinds sent change. Null goes back to the instance's default. What is " +
            "older than the new period is removed by the next retention pass, within minutes. " +
            "A shorter `auditDays` also deletes the files that rows replaced or were deleted with " +
            "longer ago than the new period.",
          tags: ["tenancy"],
          params: TenantParams,
          body: Type.Partial(Type.Object(RetentionFields)),
          response: { 200: Retention },
        },
      },
      async ({ ctx, params, body }) => {
        const set = {
          ...(body.runsDays !== undefined ? { runs_days: body.runsDays } : {}),
          ...(body.eventsDays !== undefined ? { events_days: body.eventsDays } : {}),
          ...(body.refusalsDays !== undefined ? { refusals_days: body.refusalsDays } : {}),
          ...(body.auditDays !== undefined ? { audit_days: body.auditDays } : {}),
          ...(body.figuresDays !== undefined ? { figures_days: body.figuresDays } : {}),
          ...(body.assistantDays !== undefined ? { assistant_days: body.assistantDays } : {}),
        };
        if (Object.keys(set).length === 0) {
          throw badRequest(
            "Send at least one of runsDays, eventsDays, refusalsDays, auditDays, figuresDays, assistantDays.",
          );
        }
        await ctx.mutate(async (trx, audit) => {
          await trx
            .insertInto("tenant_retention")
            .values({ tenant_id: params.t, ...set })
            .onConflict((c) =>
              c.column("tenant_id").doUpdateSet({ ...set, updated_at: new Date() }),
            )
            .execute();
          await audit({
            action: "tenant.retention_set",
            targetType: "tenant",
            targetId: params.t,
            tenantId: params.t,
            details: body,
          });
        });
        return retentionOf(params.t);
      },
    );

    // ----- Members of a tenant -----

    /** A tenant's members, each with how many roles they are given directly and groups they are in. */
    const tenantMembers = (tenantId: string) =>
      db
        .selectFrom("member")
        .innerJoin("tenant_member", "tenant_member.member_id", "member.id")
        .select([
          "member.id",
          "member.name",
          "member.email",
          "member.created_at",
          "tenant_member.suspended_at",
          sql<number>`(select count(*) from binding b where b.tenant_id = ${tenantId}
            and b.principal_type = 'member' and b.principal_id = member.id)`.as("direct_roles"),
          sql<number>`(select count(*) from group_member gm
            join principal_group g on g.id = gm.group_id
            where gm.member_id = member.id and g.tenant_id = ${tenantId})`.as("group_count"),
        ])
        .where("tenant_member.tenant_id", "=", tenantId);

    app.get(
      "/tenants/:t/members",
      {
        config: { access: access.tenant("member:read") },
        schema: {
          summary: "Members of a tenant",
          description: "The people who hold access to the tenant, with the roles they hold.",
          tags: ["identity"],
          params: TenantParams,
          querystring: SearchPageQuery,
          response: { 200: pageOf(Member) },
        },
      },
      async ({ params, query }) => {
        const args = pageArgs(query);
        let select = tenantMembers(params.t);
        if (query.search) {
          // Narrowed in SQL, then ranked as the console matches (#733).
          const near = nearSearch(query.search, ["member.email", "member.name"]);
          const candidates = await select
            .where(near.where)
            .orderBy(near.closeness, "desc")
            .orderBy("member.id")
            .limit(SEARCH_CANDIDATES)
            .execute();
          const found = searchPage(candidates, query.search, ["name", "email"], args);
          return toPage(found.rows, args, found.key, toMember);
        }
        if (args.after) select = select.where("member.id", ">", args.after);
        const rows = await select
          .orderBy("member.id")
          .limit(args.limit + 1)
          .execute();
        return toPage(rows, args, (row) => row.id, toMember);
      },
    );

    app.get(
      "/tenants/:t/members/:memberId",
      {
        config: { access: access.tenant("member:read") },
        schema: {
          summary: "One member of a tenant",
          description: "So that a link to a member opens whatever page of the list they are on.",
          tags: ["identity"],
          params: Type.Object({ t: Id, memberId: Id }),
          response: { 200: Member },
        },
      },
      async ({ params }) => {
        const row = await tenantMembers(params.t)
          .where("member.id", "=", params.memberId)
          .executeTakeFirst();
        if (!row) throw notFound("The member");
        return toMember(row);
      },
    );

    app.post(
      "/tenants/:t/members",
      {
        config: { access: access.tenant("member:write") },
        schema: {
          summary: "Add a member to a tenant",
          description:
            "Adds the existing member with that email. If there is none, `name` and `password` " +
            "are required and a new member is created. `bindings` gives them roles in the same " +
            "change, at the tenant or in a workspace; each needs `binding:write` there.",
          tags: ["identity"],
          params: TenantParams,
          body: Type.Object({
            email: Type.String({ format: "email", maxLength: 254 }),
            name: Type.Optional(Name),
            password: Type.Optional(
              Type.String({ minLength: MIN_PASSWORD_LENGTH, maxLength: 128 }),
            ),
            bindings: Type.Optional(
              Type.Array(Type.Object({ roleId: Id, workspaceId: Type.Optional(Id) }), {
                maxItems: 20,
              }),
            ),
          }),
          response: { 201: Member },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const email = body.email.trim().toLowerCase();
        // Giving access with the member needs the right to give it, at each scope.
        for (const binding of body.bindings ?? []) {
          await ctx.authorize("binding:write", {
            tenantId: params.t,
            workspaceId: binding.workspaceId,
          });
        }
        const member = await ctx.mutate(async (trx, audit) => {
          let found = await trx
            .selectFrom("member")
            .select(["id", "name", "email", "created_at"])
            .where("email", "=", email)
            .executeTakeFirst();
          const existing = found !== undefined;
          if (!found) {
            if (body.name === undefined || body.password === undefined) {
              throw badRequest("No member has that email. Send name and password to create one.");
            }
            found = await createMember(
              kernel,
              trx,
              audit,
              {
                email,
                name: body.name,
                password: body.password,
              },
              ctx.principal,
            );
          }
          // An account that was already here is read before it gains this place: where nobody has
          // proved it, what could sign in as it ends. One made by this very request is not.
          await holdAccount(trx, found.id);
          const hadAPlace = existing ? await holdsAnyPlace(trx, found.id) : false;
          await trx
            .insertInto("tenant_member")
            .values({ tenant_id: params.t, member_id: found.id })
            .execute();
          await audit({
            action: "tenant_member.added",
            targetType: "member",
            targetId: found.id,
            tenantId: params.t,
            details: { email },
          });
          if (existing) await startOverIfUnproved(trx, audit, found.id, hadAPlace, ctx.principal);
          for (const binding of body.bindings ?? []) {
            await insertBinding(trx, audit, params.t, ctx.principal, {
              principalType: "member",
              principalId: found.id,
              roleId: binding.roleId,
              workspaceId: binding.workspaceId ?? null,
              resourceId: null,
            });
          }
          return found;
        });
        return reply.code(201).send(toMember(member));
      },
    );

    app.patch(
      "/tenants/:t/members/:memberId",
      {
        config: { access: access.tenant("member:write") },
        schema: {
          summary: "Suspend or resume a member in a tenant",
          description:
            "A suspended member holds nothing in the tenant: no role, by any binding or group, " +
            "counts until they are resumed. What they were given is kept, and so is whatever " +
            "they hold in other tenants. The tenant's identity provider does this when it says " +
            "someone has left. Nobody suspends themselves.",
          tags: ["identity"],
          params: Type.Object({ t: Id, memberId: Id }),
          body: Type.Object({ suspended: Type.Boolean() }),
          response: { 200: Member },
        },
      },
      async ({ ctx, params, body }) => {
        if (body.suspended && ctx.principal.id === params.memberId) {
          throw badRequest("You cannot suspend yourself.");
        }
        return ctx.mutate((trx, audit) =>
          keepingAnAdmin(trx, params.t, async () => {
            const changed = await trx
              .updateTable("tenant_member")
              .set({
                suspended_at: body.suspended ? new Date() : null,
                suspended_by: body.suspended ? "hand" : null,
              })
              .where("tenant_id", "=", params.t)
              .where("member_id", "=", params.memberId)
              .returning("suspended_at")
              .executeTakeFirst();
            if (!changed) throw notFound("The member");
            if (body.suspended) await endSessions(trx, params.memberId, { tenantId: params.t });
            await audit({
              action: body.suspended ? "tenant_member.suspended" : "tenant_member.resumed",
              targetType: "member",
              targetId: params.memberId,
              tenantId: params.t,
            });
            const member = await trx
              .selectFrom("member")
              .select(["id", "name", "email", "created_at"])
              .where("id", "=", params.memberId)
              .executeTakeFirstOrThrow();
            return toMember({ ...member, suspended_at: changed.suspended_at });
          }),
        );
      },
    );

    app.delete(
      "/tenants/:t/members/:memberId",
      {
        config: { access: access.tenant("member:write") },
        schema: {
          summary: "Remove a member from a tenant",
          description: "Also removes the member's bindings and group memberships in the tenant.",
          tags: ["identity"],
          params: Type.Object({ t: Id, memberId: Id }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate((trx, audit) =>
          keepingAnAdmin(trx, params.t, async () => {
            await holdAccount(trx, params.memberId);
            const removed = await trx
              .deleteFrom("tenant_member")
              .where("tenant_id", "=", params.t)
              .where("member_id", "=", params.memberId)
              .returning("member_id")
              .executeTakeFirst();
            if (!removed) throw notFound("The member");
            // Their sign-ins to this tenant's apps end with their place in it.
            await endSessions(trx, params.memberId, { tenantId: params.t });
            const bindings = await trx
              .deleteFrom("binding")
              .where("tenant_id", "=", params.t)
              .where("principal_type", "=", "member")
              .where("principal_id", "=", params.memberId)
              .returning("id")
              .execute();
            await trx
              .deleteFrom("group_member")
              .where("member_id", "=", params.memberId)
              .where("group_id", "in", (eb) =>
                eb.selectFrom("principal_group").select("id").where("tenant_id", "=", params.t),
              )
              .execute();
            // What the tenant's providers knew of the person goes with them.
            await trx
              .deleteFrom("identity_link")
              .where("tenant_id", "=", params.t)
              .where("principal_type", "=", "member")
              .where("principal_id", "=", params.memberId)
              .execute();
            await trx
              .deleteFrom("scim_user")
              .where("tenant_id", "=", params.t)
              .where("principal_type", "=", "member")
              .where("principal_id", "=", params.memberId)
              .execute();
            await audit({
              action: "tenant_member.removed",
              targetType: "member",
              targetId: params.memberId,
              tenantId: params.t,
              details: { bindingsRemoved: bindings.length },
            });
            // Nothing that signed in as the account stays for the next tenant that adds it.
            await stripIfNoMembership(trx, audit, params.memberId, [params.t]);
          }),
        );
        return reply.code(204).send(null);
      },
    );

    // ----- Groups -----

    app.get(
      "/tenants/:t/groups",
      {
        config: { access: access.tenant("group:read") },
        schema: {
          summary: "Groups in a tenant",
          description:
            "The tenant's groups of members. A binding made to a group gives its role to everyone in it.",
          tags: ["identity"],
          params: TenantParams,
          querystring: NamedListQuery,
          response: { 200: pageOf(Group) },
        },
      },
      async ({ params, query }) => {
        let select = db.selectFrom("principal_group").selectAll().where("tenant_id", "=", params.t);
        const args = pageArgs(query);
        if (query.search) {
          const near = nearSearch(query.search, ["name"]);
          const candidates = await select
            .where(near.where)
            .orderBy(near.closeness, "desc")
            .orderBy("name")
            .orderBy("id")
            .limit(SEARCH_CANDIDATES)
            .execute();
          if (query.limit === undefined) {
            return {
              items: rank(query.search, candidates, ["name"]).map(toGroup),
              nextCursor: null,
            };
          }
          const found = searchPage(candidates, query.search, ["name"], {
            ...args,
            limit: query.limit,
          });
          return toPage(found.rows, { ...args, limit: query.limit }, found.key, toGroup);
        }
        const after = afterName(args.after);
        if (after) {
          select = select.where((eb) =>
            eb.or([
              eb("name", ">", after.name),
              eb.and([eb("name", "=", after.name), eb("id", ">", after.id)]),
            ]),
          );
        }
        select = select.orderBy("name").orderBy("id");
        if (query.limit === undefined) {
          return { items: (await select.execute()).map(toGroup), nextCursor: null };
        }
        const rows = await select.limit(query.limit + 1).execute();
        return toPage(rows, { ...args, limit: query.limit }, nameKey, toGroup);
      },
    );

    app.get(
      "/tenants/:t/me/groups",
      {
        config: { access: access.signedIn },
        schema: {
          summary: "The groups the caller is in, in a tenant",
          description:
            "The caller's own groups only: a member's groups of members, with what each is " +
            "called now. A page's rules name groups, and a console page is drawn by them.",
          tags: ["identity"],
          params: TenantParams,
          response: {
            200: Type.Object({
              items: Type.Array(Type.Object({ key: Type.String(), name: Type.String() })),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const { id, type } = ctx.principal;
        if (type !== "member" || !id) return { items: [] };
        const rows = await db
          .selectFrom("group_member")
          .innerJoin("principal_group", "principal_group.id", "group_member.group_id")
          .select(["principal_group.key", "principal_group.name"])
          .where("group_member.member_id", "=", id)
          .where("principal_group.tenant_id", "=", params.t)
          .orderBy("principal_group.name")
          .execute();
        return { items: rows };
      },
    );

    app.post(
      "/tenants/:t/groups",
      {
        config: { access: access.tenant("group:write") },
        schema: {
          summary: "Create a group",
          description:
            "Makes an empty group. Add members to it, then bind a role to the group. Audited.",
          tags: ["identity"],
          params: TenantParams,
          body: Type.Object({
            name: Name,
            description: Type.Optional(Type.String({ maxLength: ACCESS_DESCRIPTION_MAX })),
          }),
          response: { 201: Group, 202: Waiting },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const made = await ctx.mutate(async (trx, audit) => {
          const key = await freeKey(trx, params.t, "group", body.name);
          const released = await releaseOne(
            trx,
            audit,
            params.t,
            ctx.principal,
            {
              op: "put",
              resource: {
                kind: "group",
                key,
                body: {
                  title: body.name.trim(),
                  ...(body.description?.trim() ? { description: body.description.trim() } : {}),
                },
              },
            },
            `Made the group ${body.name.trim()}`,
          );
          if (released.status !== "applied") return { released, row: undefined };
          const row = await trx
            .selectFrom("principal_group")
            .selectAll()
            .where("tenant_id", "=", params.t)
            .where("key", "=", key)
            .executeTakeFirstOrThrow();
          return { released, row };
        });
        return made.row
          ? reply.code(201).send(toGroup(made.row))
          : reply.code(202).send(waiting(made.released));
      },
    );

    app.patch(
      "/tenants/:t/groups/:g",
      {
        config: { access: access.tenant("group:write") },
        schema: {
          summary: "Change what a group is called or what it is for",
          description:
            "Its key stays, so everything that names the group by key keeps working. A group " +
            "an identity provider made can be given a description, and keeps the provider's name.",
          tags: ["identity"],
          params: GroupParams,
          body: Type.Object({
            name: Type.Optional(Name),
            description: Type.Optional(Type.String({ maxLength: ACCESS_DESCRIPTION_MAX })),
            signInValues: Type.Optional(SignInValues),
          }),
          response: { 200: Group, 202: Waiting },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const changed = await ctx.mutate(async (trx, audit) => {
          const now = await accessResource(trx, params.t, "group", params.g);
          if (!now) throw notFound("The group");
          if (now.managedBy === "provider" && body.name !== undefined) {
            throw conflict(
              "This group is made by the identity provider, which names it. Rename it there.",
            );
          }
          if (now.managedBy === "provider" && body.signInValues !== undefined) {
            throw conflict(
              "This group is made by the identity provider, which fills it. Change it there.",
            );
          }
          const description =
            body.description?.trim() ?? (now.resource.body.description as string | undefined);
          const { description: _was, membership: _kept, ...rest } = now.resource.body;
          const values =
            body.signInValues !== undefined
              ? [...new Set(body.signInValues.map((one) => one.trim()).filter(Boolean))].sort()
              : ((now.resource.body.membership as { sso?: { values?: string[] } } | undefined)?.sso
                  ?.values ?? []);
          const released = await releaseOne(
            trx,
            audit,
            params.t,
            ctx.principal,
            {
              op: "put",
              resource: {
                ...now.resource,
                body: {
                  ...rest,
                  title: body.name?.trim() ?? (now.resource.body.title as string),
                  ...(description ? { description } : {}),
                  ...(values.length > 0 ? { membership: { sso: { values } } } : {}),
                },
              },
            },
            `Changed the group ${now.resource.body.title as string}`,
          );
          if (released.status !== "applied") return { released, row: undefined };
          const row = await trx
            .selectFrom("principal_group")
            .selectAll()
            .where("id", "=", params.g)
            .executeTakeFirstOrThrow();
          return { released, row };
        });
        return changed.row ? toGroup(changed.row) : reply.code(202).send(waiting(changed.released));
      },
    );

    app.get(
      "/tenants/:t/groups/:g",
      {
        config: { access: access.tenant("group:read") },
        schema: {
          summary: "One group and its members",
          description: "The group and the members in it.",
          tags: ["identity"],
          params: GroupParams,
          response: { 200: Type.Object({ ...Group.properties, members: Type.Array(Member) }) },
        },
      },
      async ({ params }) => {
        const group = await db
          .selectFrom("principal_group")
          .selectAll()
          .where("id", "=", params.g)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!group) throw notFound("The group");
        const members = await db
          .selectFrom("member")
          .innerJoin("group_member", "group_member.member_id", "member.id")
          .select(["member.id", "member.name", "member.email", "member.created_at"])
          .where("group_member.group_id", "=", params.g)
          .orderBy("member.email")
          .execute();
        return { ...toGroup(group), members: members.map(toMember) };
      },
    );

    app.delete(
      "/tenants/:t/groups/:g",
      {
        config: { access: access.tenant("group:write") },
        schema: {
          summary: "Delete a group and what it was given",
          description:
            "Refused with `principal_in_use` while a workspace's bundle still gives the group " +
            "access: remove it from that code first, so the bundle and the tenant agree.",
          tags: ["identity"],
          params: GroupParams,
          response: { 204: NoContent, 202: Waiting },
        },
      },
      async ({ ctx, params }, reply) => {
        const released = await ctx.mutate(async (trx, audit) => {
          const now = await accessResource(trx, params.t, "group", params.g);
          if (!now) throw notFound("The group");
          return releaseOne(
            trx,
            audit,
            params.t,
            ctx.principal,
            { op: "delete", kind: "group", key: now.resource.key },
            `Deleted the group ${now.resource.body.title as string}`,
          );
        });
        return released.status === "applied"
          ? reply.code(204).send(null)
          : reply.code(202).send(waiting(released));
      },
    );

    app.put(
      "/tenants/:t/groups/:g/members/:memberId",
      {
        config: { access: access.tenant("group:write") },
        schema: {
          summary: "Add a tenant member to a group",
          description: "Only a member of the tenant can be added. Audited.",
          tags: ["identity"],
          params: GroupMemberParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate(async (trx, audit) => {
          const group = await trx
            .selectFrom("principal_group")
            .select("id")
            .where("id", "=", params.g)
            .where("tenant_id", "=", params.t)
            .executeTakeFirst();
          if (!group) throw notFound("The group");
          const member = await trx
            .selectFrom("tenant_member")
            .select("member_id")
            .where("tenant_id", "=", params.t)
            .where("member_id", "=", params.memberId)
            .executeTakeFirst();
          if (!member) throw notFound("The member");
          // Whoever joins holds what the group is given: that is a grant, held to the same rule.
          await requireToHandOver(trx, ctx.principal, params.t, "group", params.g);
          await trx
            .insertInto("group_member")
            .values({ group_id: params.g, member_id: params.memberId })
            .onConflict((oc) => oc.doNothing())
            .execute();
          await audit({
            action: "group_member.added",
            targetType: "group",
            targetId: params.g,
            tenantId: params.t,
            details: { memberId: params.memberId },
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.delete(
      "/tenants/:t/groups/:g/members/:memberId",
      {
        config: { access: access.tenant("group:write") },
        schema: {
          summary: "Remove a member from a group",
          description:
            "The member loses what the group's bindings gave, and keeps what is bound to them directly. Audited.",
          tags: ["identity"],
          params: GroupMemberParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate((trx, audit) =>
          keepingAnAdmin(trx, params.t, async () => {
            const removed = await trx
              .deleteFrom("group_member")
              .where("group_id", "=", params.g)
              .where("member_id", "=", params.memberId)
              .where("group_id", "in", (eb) =>
                eb.selectFrom("principal_group").select("id").where("tenant_id", "=", params.t),
              )
              .returning("member_id")
              .executeTakeFirst();
            if (!removed) throw notFound("The group member");
            await audit({
              action: "group_member.removed",
              targetType: "group",
              targetId: params.g,
              tenantId: params.t,
              details: { memberId: params.memberId },
            });
          }),
        );
        return reply.code(204).send(null);
      },
    );

    // ----- Service accounts -----

    app.get(
      "/tenants/:t/service-accounts",
      {
        config: { access: access.tenant("service_account:read") },
        schema: {
          summary: "Service accounts in a tenant",
          description:
            "The accounts that act for programs. A service account holds only what is bound to it.",
          tags: ["identity"],
          params: TenantParams,
          response: { 200: listOf(ServiceAccount) },
        },
      },
      async ({ params }) => {
        const rows = await db
          .selectFrom("service_account")
          .selectAll()
          .where("tenant_id", "=", params.t)
          .orderBy("name")
          .execute();
        return { items: rows.map(toServiceAccount) };
      },
    );

    app.post(
      "/tenants/:t/service-accounts",
      {
        config: { access: access.tenant("service_account:write") },
        schema: {
          summary: "Create a service account",
          description:
            "A named identity for a program, with no keys until one is made. Bind a role to it to give it anything. Audited.",
          tags: ["identity"],
          params: TenantParams,
          body: Type.Object({
            name: Name,
            description: Type.Optional(Type.String({ maxLength: ACCESS_DESCRIPTION_MAX })),
          }),
          response: { 201: ServiceAccount, 202: Waiting },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const made = await ctx.mutate(async (trx, audit) => {
          const key = await freeKey(trx, params.t, "service_account", body.name);
          const released = await releaseOne(
            trx,
            audit,
            params.t,
            ctx.principal,
            {
              op: "put",
              resource: {
                kind: "service_account",
                key,
                body: {
                  title: body.name.trim(),
                  ...(body.description?.trim() ? { description: body.description.trim() } : {}),
                },
              },
            },
            `Made the service account ${body.name.trim()}`,
          );
          if (released.status !== "applied") return { released, row: undefined };
          const row = await trx
            .selectFrom("service_account")
            .selectAll()
            .where("tenant_id", "=", params.t)
            .where("key", "=", key)
            .executeTakeFirstOrThrow();
          return { released, row };
        });
        return made.row
          ? reply.code(201).send(toServiceAccount(made.row))
          : reply.code(202).send(waiting(made.released));
      },
    );

    app.patch(
      "/tenants/:t/service-accounts/:id",
      {
        config: { access: access.tenant("service_account:write") },
        schema: {
          summary: "Change what a service account is called or what it is for",
          description: "Its key and its API keys stay.",
          tags: ["identity"],
          params: Type.Object({ t: Id, id: Id }),
          body: Type.Object({
            name: Type.Optional(Name),
            description: Type.Optional(Type.String({ maxLength: ACCESS_DESCRIPTION_MAX })),
          }),
          response: { 200: ServiceAccount, 202: Waiting },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const changed = await ctx.mutate(async (trx, audit) => {
          const now = await accessResource(trx, params.t, "service_account", params.id);
          if (!now) throw notFound("The service account");
          const description =
            body.description?.trim() ?? (now.resource.body.description as string | undefined);
          const released = await releaseOne(
            trx,
            audit,
            params.t,
            ctx.principal,
            {
              op: "put",
              resource: {
                ...now.resource,
                body: {
                  title: body.name?.trim() ?? (now.resource.body.title as string),
                  ...(description ? { description } : {}),
                },
              },
            },
            `Changed the service account ${now.resource.body.title as string}`,
          );
          if (released.status !== "applied") return { released, row: undefined };
          const row = await trx
            .selectFrom("service_account")
            .selectAll()
            .where("id", "=", params.id)
            .executeTakeFirstOrThrow();
          return { released, row };
        });
        return changed.row
          ? toServiceAccount(changed.row)
          : reply.code(202).send(waiting(changed.released));
      },
    );

    app.delete(
      "/tenants/:t/service-accounts/:id",
      {
        config: { access: access.tenant("service_account:write") },
        schema: {
          summary: "Delete a service account, its keys and what it was given",
          description:
            "Refused with `principal_in_use` while a workspace's bundle still gives it access.",
          tags: ["identity"],
          params: Type.Object({ t: Id, id: Id }),
          response: { 204: NoContent, 202: Waiting },
        },
      },
      async ({ ctx, params }, reply) => {
        const released = await ctx.mutate(async (trx, audit) => {
          const now = await accessResource(trx, params.t, "service_account", params.id);
          if (!now) throw notFound("The service account");
          return releaseOne(
            trx,
            audit,
            params.t,
            ctx.principal,
            { op: "delete", kind: "service_account", key: now.resource.key },
            `Deleted the service account ${now.resource.body.title as string}`,
          );
        });
        return released.status === "applied"
          ? reply.code(204).send(null)
          : reply.code(202).send(waiting(released));
      },
    );

    app.get(
      "/tenants/:t/service-accounts/:id/api-keys",
      {
        config: { access: access.tenant("service_account:read") },
        schema: {
          summary: "A service account's API keys",
          description:
            "The keys made for the account. A key's full value is shown once, when it is made, and is not in this list.",
          tags: ["identity"],
          params: Type.Object({ t: Id, id: Id }),
          response: { 200: listOf(ApiKey) },
        },
      },
      async ({ params }) => {
        const account = await db
          .selectFrom("service_account")
          .select("id")
          .where("id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!account) throw notFound("The service account");
        const rows = await db
          .selectFrom("api_key")
          .selectAll("api_key")
          .innerJoin("service_account", "service_account.id", "api_key.owner_id")
          .where("api_key.owner_type", "=", "service_account")
          .where("api_key.owner_id", "=", params.id)
          .where("service_account.tenant_id", "=", params.t)
          .orderBy("api_key.id")
          .execute();
        return { items: rows.map(toApiKey) };
      },
    );

    app.post(
      "/tenants/:t/service-accounts/:id/api-keys",
      {
        config: { access: access.tenant("service_account:write") },
        schema: {
          summary: "Create an API key for a service account",
          description:
            "The key acts as the service account. Its value is in the answer and is never shown again. Audited.",
          tags: ["identity"],
          params: Type.Object({ t: Id, id: Id }),
          body: NewApiKeyBody,
          response: { 201: NewApiKey },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const created = await ctx.mutate(async (trx, audit) => {
          const account = await trx
            .selectFrom("service_account")
            .select("id")
            .where("id", "=", params.id)
            .where("tenant_id", "=", params.t)
            .executeTakeFirst();
          if (!account) throw notFound("The service account");
          // A key acts as the account, so it hands over what the account is given.
          await requireToHandOver(trx, ctx.principal, params.t, "service_account", params.id);
          const key = await insertApiKey(
            trx,
            { type: "service_account", id: params.id },
            body,
            ctx.principal.type === "member" ? ctx.principal.id : null,
          );
          await audit({
            action: "api_key.created",
            targetType: "api_key",
            targetId: key.id,
            tenantId: params.t,
            details: { name: key.name, ownerType: "service_account", ownerId: params.id },
          });
          return key;
        });
        return reply.code(201).send(created);
      },
    );

    app.delete(
      "/tenants/:t/service-accounts/:id/api-keys/:keyId",
      {
        config: { access: access.tenant("service_account:write") },
        schema: {
          summary: "Revoke a service account's API key",
          description: "The key stops working. Audited.",
          tags: ["identity"],
          params: Type.Object({ t: Id, id: Id, keyId: Id }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate(async (trx, audit) => {
          const revoked = await trx
            .updateTable("api_key")
            .set({ revoked_at: new Date() })
            .where("id", "=", params.keyId)
            .where("owner_type", "=", "service_account")
            .where("owner_id", "=", params.id)
            .where("revoked_at", "is", null)
            .where("owner_id", "in", (eb) =>
              eb.selectFrom("service_account").select("id").where("tenant_id", "=", params.t),
            )
            .returning("id")
            .executeTakeFirst();
          if (!revoked) throw notFound("The API key");
          await audit({
            action: "api_key.revoked",
            targetType: "api_key",
            targetId: params.keyId,
            tenantId: params.t,
          });
        });
        return reply.code(204).send(null);
      },
    );
  };
}
