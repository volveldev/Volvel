import { type FastifyPluginAsyncTypebox, Type } from "@fastify/type-provider-typebox";
import type { TenantResource } from "@volvel/db";
import { renderTenantFiles, TENANT_FOLDER } from "@volvel/manifest";
import { tenantHolders } from "../kernel/administer.js";
import { mutate } from "../kernel/audit.js";
import { badRequest, HttpError, notFound } from "../kernel/errors.js";
import { access, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import {
  type AccessAsk,
  type AccessSummary,
  askedBy,
  currentAccess,
  decideRelease,
  releaseAccess,
  rollbackAsks,
} from "../kernel/tenant/releases.js";
import { PageQuery, pageOf } from "../pagination.js";
import { Id, NullableId, NullableString, pageArgs, Time, toPage, waiting } from "./shared.js";

const Resource = Type.Object({
  kind: Type.String(),
  key: Type.String({ maxLength: 63 }),
  body: Type.Record(Type.String(), Type.Unknown()),
});
const Summary = Type.Object({
  created: Type.Integer(),
  updated: Type.Integer(),
  deleted: Type.Integer(),
  unchanged: Type.Integer(),
  changes: Type.Array(
    Type.Object({
      change: Type.String(),
      kind: Type.String(),
      key: Type.String(),
      label: Type.String({ description: "The title, or for a binding what it gives to whom." }),
    }),
  ),
  warnings: Type.Array(Type.String()),
});

/** What a change that waits for a second person answers: the same shape wherever access is changed. */
const WaitingRelease = Type.Object(
  {
    waiting: Type.Literal(true),
    release: Type.Object({
      id: Id,
      number: Type.Integer(),
      status: Type.String(),
      summary: Summary,
    }),
    detail: Type.String(),
  },
  { description: "Nothing changed yet. The tenant asks for a second person to approve it." },
);
const ReleaseStatus = Type.Union([
  Type.Literal("applied"),
  Type.Literal("awaiting_approval"),
  Type.Literal("declined"),
  Type.Literal("withdrawn"),
  Type.Literal("superseded"),
]);
const Release = Type.Object({
  id: Id,
  number: Type.Integer(),
  scope: Type.String({ description: "full: a whole set, from a repository. partial: one change." }),
  status: Type.String({
    description: "applied, awaiting_approval, declined, withdrawn or superseded.",
  }),
  origin: Type.String(),
  message: NullableString,
  summary: Summary,
  createdByType: Type.String(),
  createdById: NullableId,
  createdBy: NullableString,
  createdAt: Time,
  decidedBy: NullableString,
  decidedAt: Type.Union([Time, Type.Null()]),
  comment: NullableString,
  appliedAt: Type.Union([Time, Type.Null()]),
});
const AllowDelete = Type.Optional(
  Type.Array(Type.String({ maxLength: 200 }), {
    maxItems: 500,
    description:
      "What a full access change may remove, each as `<kind>/<key>`. Without it, removing what the " +
      "tenant has and the access change does not is refused with `delete_not_allowed`.",
  }),
);

class DryRun extends Error {}

const EMPTY: AccessSummary = {
  created: 0,
  updated: 0,
  deleted: 0,
  unchanged: 0,
  changes: [],
  warnings: [],
};

/** A tenant's access as resources: reading it, changing it, and the access changes there were. */
export function accessReleaseRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const names = async (ids: (string | null)[]) => {
      const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
      if (wanted.length === 0) return new Map<string, string>();
      const rows = await db
        .selectFrom("member")
        .select(["id", "name"])
        .where("id", "in", wanted)
        .execute();
      const accounts = await db
        .selectFrom("service_account")
        .select(["id", "name"])
        .where("id", "in", wanted)
        .execute();
      return new Map([...rows, ...accounts].map((row) => [row.id, row.name]));
    };
    /**
     * The access changes the caller may read. Whoever may not read access reads what they asked
     * for (as `askedBy` has it), and nothing else. Someone who asked for nothing, or has no
     * standing in the tenant, is refused, as for a tenant that is not there.
     */
    const readable = async (ctx: RequestContext, tenantId: string) => {
      const at = { tenantId };
      const every = db.selectFrom("tenant_release").where("tenant_id", "=", tenantId);
      if (await ctx.allowed("access:read", at)) return every;
      const { type, id } = ctx.principal;
      const own = every.where((eb) =>
        id === null
          ? eb.lit(false)
          : eb.or([
              eb.and([eb("created_by_type", "=", type), eb("created_by_id", "=", id)]),
              ...(type === "member" ? [eb("asked_through", "=", id)] : []),
            ]),
      );
      const any = await own.select("id").limit(1).executeTakeFirst();
      if (!any || !(await ctx.standsIn(tenantId))) await ctx.authorize("access:read", at);
      return own;
    };
    const load = (from: Awaited<ReturnType<typeof readable>>) => from.selectAll().execute();
    type Row = Awaited<ReturnType<typeof load>>[number];
    const show = (row: Row, who: Map<string, string>) => ({
      id: row.id,
      number: row.number,
      scope: row.scope,
      status: row.status,
      origin: row.origin,
      message: row.message,
      summary: { ...EMPTY, ...(row.summary as Partial<AccessSummary>) },
      createdByType: row.created_by_type,
      createdById: row.created_by_id,
      createdBy: row.created_by_id ? (who.get(row.created_by_id) ?? null) : null,
      createdAt: row.created_at.toISOString(),
      decidedBy: row.decided_by_id ? (who.get(row.decided_by_id) ?? null) : null,
      decidedAt: row.decided_at?.toISOString() ?? null,
      comment: row.comment,
      appliedAt: row.applied_at?.toISOString() ?? null,
    });

    app.get(
      "/tenants/:t/access",
      {
        config: { access: access.tenant("access:read") },
        schema: {
          summary: "The tenant's access as resources, and as the files a repository keeps",
          description:
            "Member groups, groups of end users, service accounts, the tenant's own roles, and " +
            "what each group or service account is given. Who is in a group is not here: people " +
            "stay state. Groups an identity provider made are left out. `files` are relative to " +
            "the repository's tenant folder.",
          tags: ["access"],
          params: Type.Object({ t: Id }),
          response: {
            200: Type.Object({
              folder: Type.String(),
              approval: Type.Boolean({
                description: "Whether a change waits for a second person.",
              }),
              mayChange: Type.Boolean({
                description:
                  "Whether the caller may change access: answer an access change that waits, or go back to one.",
              }),
              resources: Type.Array(Resource),
              files: Type.Array(Type.Object({ path: Type.String(), content: Type.String() })),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const resources = await currentAccess(db, params.t);
        const tenant = await db
          .selectFrom("tenant")
          .select("access_approval")
          .where("id", "=", params.t)
          .executeTakeFirstOrThrow();
        return {
          folder: TENANT_FOLDER,
          approval: tenant.access_approval,
          mayChange: await ctx.allowed("access:write", { tenantId: params.t }),
          resources,
          files: renderTenantFiles(resources),
        };
      },
    );

    app.put(
      "/tenants/:t/access/approval",
      {
        config: { access: access.tenant("access:write") },
        schema: {
          summary: "Say whether a change to access waits for a second person",
          description:
            "With it on, an access change and every change to a group, a service account or a role made " +
            "in the console waits until someone else who may change approves it. Turning it on " +
            "needs two who may.",
          tags: ["access"],
          params: Type.Object({ t: Id }),
          body: Type.Object({ required: Type.Boolean() }),
          response: { 200: Type.Object({ required: Type.Boolean() }) },
        },
      },
      async ({ ctx, params, body }) => {
        if (body.required) {
          const may = await tenantHolders(kernel.db, params.t, "access:write");
          if (may.length < 2) {
            throw new HttpError(
              409,
              "approval_needs_two",
              "Approval needs two people who may change the tenant's access, so that one can answer the other. Give a second member a role with access:write first.",
            );
          }
        }
        await ctx.mutate(async (trx, audit) => {
          await trx
            .updateTable("tenant")
            .set({ access_approval: body.required })
            .where("id", "=", params.t)
            .execute();
          await audit({
            action: "access.approval_changed",
            targetType: "tenant",
            targetId: params.t,
            tenantId: params.t,
            details: { required: body.required },
          });
        });
        return { required: body.required };
      },
    );

    const ReleaseBody = Type.Object({
      resources: Type.Array(Resource, {
        maxItems: 5000,
        description: "The whole set, as the repository has it.",
      }),
      message: Type.Optional(Type.String({ maxLength: 500 })),
      allowDelete: AllowDelete,
    });
    const asksOf = (resources: TenantResource[]): AccessAsk[] =>
      resources.map((resource) => ({ op: "put", resource }));

    app.post(
      "/tenants/:t/access/plan",
      {
        config: { access: access.tenant("access:read") },
        schema: {
          summary: "What an access change from a set would do",
          description:
            "Found by carrying the access change out and taking it all back, so it is exactly what the " +
            "access change would then do, including why it would be refused.",
          tags: ["access"],
          params: Type.Object({ t: Id }),
          body: ReleaseBody,
          response: {
            200: Type.Object({
              possible: Type.Boolean(),
              refusal: Type.Union([
                Type.Object({
                  code: Type.String(),
                  detail: Type.String(),
                  errors: Type.Array(Type.Object({ path: Type.String(), message: Type.String() })),
                }),
                Type.Null(),
              ]),
              summary: Type.Union([Summary, Type.Null()]),
              waits: Type.Boolean({
                description: "Whether the access change would wait for a second person.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        const tenant = await db
          .selectFrom("tenant")
          .select("access_approval")
          .where("id", "=", params.t)
          .executeTakeFirstOrThrow();
        // A plan is asked with a body, so it is a POST, and it leaves nothing behind.
        ctx.mutated = true;
        let summary: AccessSummary | undefined;
        try {
          await mutate(db, ctx.actor, async (trx, audit) => {
            summary = (
              await releaseAccess(trx, audit, params.t, ctx.principal, {
                scope: "full",
                asks: asksOf(body.resources),
                origin: "cli",
                allowDelete: body.allowDelete,
                approved: true,
              })
            ).summary;
            throw new DryRun();
          });
        } catch (error) {
          if (error instanceof HttpError && error.statusCode < 500) {
            return {
              possible: false,
              refusal: {
                code: error.problemCode,
                detail: error.message,
                errors: error.issues ?? [],
              },
              summary: null,
              waits: tenant.access_approval,
            };
          }
          if (!(error instanceof DryRun)) throw error;
        }
        return {
          possible: true,
          refusal: null,
          summary: summary ?? null,
          waits: tenant.access_approval && (summary?.changes.length ?? 0) > 0,
        };
      },
    );

    app.post(
      "/tenants/:t/access/releases",
      {
        config: { access: access.tenant("access:write") },
        schema: {
          summary: "Change the tenant's access",
          description:
            "Changes the tenant's groups, service accounts, roles and what they are given to " +
            "match the set, in one transaction. What the set does not have is removed only when " +
            "allowed by name. When the tenant asks for a second person, the access change waits (202) " +
            "and nothing changes until it is approved.",
          tags: ["access"],
          params: Type.Object({ t: Id }),
          body: ReleaseBody,
          response: {
            201: Type.Object({
              id: Id,
              number: Type.Integer(),
              status: Type.String(),
              summary: Summary,
            }),
            202: WaitingRelease,
          },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const released = await ctx.mutate((trx, audit) =>
          releaseAccess(trx, audit, params.t, ctx.principal, {
            scope: "full",
            asks: asksOf(body.resources),
            message: body.message,
            origin: ctx.principal.type === "member" ? "cli" : "api",
            allowDelete: body.allowDelete,
          }),
        );
        return released.status === "applied"
          ? reply.code(201).send(released)
          : reply.code(202).send({
              ...waiting(released),
              release: {
                id: released.id,
                number: released.number,
                status: released.status,
                summary: released.summary,
              },
              detail: `Access change ${released.number} waits for a second person. Nothing changed yet: someone else who may change access has to approve it.`,
            });
      },
    );

    app.get(
      "/tenants/:t/access/releases",
      {
        config: {
          access: access.custom(
            "Needs access:read. Without it, a person reads the access changes they asked for themselves.",
          ),
        },
        schema: {
          summary: "The access changes of the tenant's access, newest first",
          description:
            "Each access change of the tenant's access as a set: who asked, what it changed and how " +
            "it ended. `nextCursor` pages through them to the first one. Without a `limit`, a page is 200.",
          tags: ["access"],
          params: Type.Object({ t: Id }),
          querystring: Type.Object({
            ...PageQuery.properties,
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 200 })),
            status: Type.Optional(ReleaseStatus),
          }),
          response: { 200: pageOf(Release) },
        },
      },
      async ({ ctx, params, query }) => {
        const page = pageArgs(query);
        const after = page.after === undefined ? undefined : Number(page.after);
        if (after !== undefined && !Number.isSafeInteger(after))
          throw badRequest("The cursor is not valid.");
        let select = await readable(ctx, params.t);
        if (query.status) select = select.where("status", "=", query.status);
        if (after !== undefined) select = select.where("number", "<", after);
        const rows = await load(select.orderBy("number", "desc").limit(page.limit + 1));
        const who = await names(rows.flatMap((row) => [row.created_by_id, row.decided_by_id]));
        return toPage(
          rows,
          page,
          (row) => String(row.number),
          (row) => show(row, who),
        );
      },
    );

    app.get(
      "/tenants/:t/access/releases/:id",
      {
        config: {
          access: access.custom(
            "Needs access:read. Without it, a person reads the access changes they asked for themselves.",
          ),
        },
        schema: {
          summary: "One access change",
          description: "For a link to an access change, however old it is.",
          tags: ["access"],
          params: Type.Object({ t: Id, id: Id }),
          response: { 200: Release },
        },
      },
      async ({ ctx, params }) => {
        const [row] = await load((await readable(ctx, params.t)).where("id", "=", params.id));
        if (!row) throw notFound("The access change");
        return show(row, await names([row.created_by_id, row.decided_by_id]));
      },
    );

    app.post(
      "/tenants/:t/access/releases/:id/decision",
      {
        config: {
          access: access.custom(
            "Whoever asked withdraws their own access change with no permission. Approving or declining needs access:write.",
          ),
        },
        schema: {
          summary: "Approve, decline or withdraw an access change that waits",
          description:
            "Approving applies it, and is done by someone other than whoever asked. If the " +
            "tenant's access changed since it was asked for, so that it would do something else, " +
            "it is refused with `release_stale`. Whoever asked can withdraw it, with no other " +
            "permission than being the one who asked. Answering needs `access:write`.",
          tags: ["access"],
          params: Type.Object({ t: Id, id: Id }),
          body: Type.Object({
            decision: Type.Union([
              Type.Literal("approve"),
              Type.Literal("decline"),
              Type.Literal("withdraw"),
            ]),
            comment: Type.Optional(Type.String({ maxLength: 1000 })),
          }),
          response: {
            200: Type.Object({ id: Id, number: Type.Integer(), status: Type.String() }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        const asked =
          body.decision === "withdraw"
            ? await db
                .selectFrom("tenant_release")
                .select(["created_by_type", "created_by_id", "asked_through"])
                .where("tenant_id", "=", params.t)
                .where("id", "=", params.id)
                .executeTakeFirst()
            : undefined;
        // Their own, while they stand in the tenant: someone who left it withdraws nothing there.
        const at = { tenantId: params.t };
        const theirs =
          asked !== undefined && askedBy(asked, ctx.principal) && (await ctx.standsIn(params.t));
        if (!theirs) await ctx.authorize("access:write", at);
        return ctx.mutate((trx, audit) =>
          decideRelease(
            trx,
            audit,
            params.t,
            ctx.principal,
            params.id,
            body.decision,
            body.comment,
          ),
        );
      },
    );

    app.get(
      "/tenants/:t/access/releases/:id/rollback",
      {
        config: { access: access.tenant("access:write") },
        schema: {
          summary: "What going back to an access change would do",
          description:
            "Read-only: the asks that going back would make, and the keys of what it removes " +
            "because it was made since (`allowDelete`, as `kind/key`). Changes nothing.",
          tags: ["access"],
          params: Type.Object({ t: Id, id: Id }),
          response: {
            200: Type.Object({
              number: Type.Integer(),
              asks: Type.Array(Type.Any()),
              allowDelete: Type.Array(Type.String()),
              warnings: Type.Array(Type.String(), {
                description: "What going back leaves out because it no longer exists.",
              }),
              removes: Type.Array(
                Type.Object({ kind: Type.String(), key: Type.String(), label: Type.String() }),
              ),
            }),
          },
        },
      },
      async ({ params }) => rollbackAsks(db, params.t, params.id),
    );

    app.post(
      "/tenants/:t/access/releases/:id/rollback",
      {
        config: { access: access.tenant("access:write") },
        schema: {
          summary: "Go back to the access an earlier access change left",
          description:
            "A new access change of that access change's whole set. What was made since is removed, and it " +
            "waits for approval like any other. Groups an identity provider made are untouched.",
          tags: ["access"],
          params: Type.Object({ t: Id, id: Id }),
          response: {
            201: Type.Object({
              id: Id,
              number: Type.Integer(),
              status: Type.String(),
              summary: Summary,
            }),
            202: WaitingRelease,
          },
        },
      },
      async ({ ctx, params }, reply) => {
        const released = await ctx.mutate(async (trx, audit) => {
          const back = await rollbackAsks(trx, params.t, params.id);
          return releaseAccess(trx, audit, params.t, ctx.principal, {
            scope: "full",
            asks: back.asks,
            allowDelete: back.allowDelete,
            message: `Back to access change ${back.number}`,
            origin: "rollback",
            notes: back.warnings,
          });
        });
        return released.status === "applied"
          ? reply.code(201).send(released)
          : reply.code(202).send({
              ...waiting(released),
              release: {
                id: released.id,
                number: released.number,
                status: released.status,
                summary: released.summary,
              },
              detail: `Access change ${released.number} waits for a second person. Nothing changed yet: someone else who may change access has to approve it.`,
            });
      },
    );
  };
}
