import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { newId } from "@volvel/db";
import { Type } from "typebox";
import { badRequest, conflict, notFound } from "../kernel/errors.js";
import { access, findWorkspace } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { removeObjects } from "../kernel/object-removal.js";
import { requireToCloneAccess, runClone } from "../kernel/tenancy/clone.js";
import { cloneHolds } from "../kernel/tenancy/clone-holds.js";
import { deleteTenant, deleteWorkspace, deletingOnce } from "../kernel/tenancy/remove.js";
import { listOf } from "../pagination.js";
import {
  AnyObject,
  Id,
  iso,
  isoOrNull,
  Name,
  NoContent,
  NullableString,
  NullableTime,
  Slug,
  TenantParams,
  Time,
  WorkspaceParams,
} from "./shared.js";

const Clone = Type.Object({
  id: Id,
  sourceWorkspaceId: Id,
  workspaceId: Id,
  status: Type.Union(
    [
      Type.Literal("queued"),
      Type.Literal("running"),
      Type.Literal("succeeded"),
      Type.Literal("failed"),
    ],
    { description: "`queued`: a clone with data waiting for another to finish copying." },
  ),
  withData: Type.Boolean(),
  safe: Type.Boolean(),
  report: AnyObject,
  error: NullableString,
  createdAt: Time,
  finishedAt: NullableTime,
});
interface CloneRow {
  id: string;
  source_workspace_id: string;
  workspace_id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  with_data: boolean;
  safe: boolean;
  report: Record<string, unknown>;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
}
const toClone = (row: CloneRow) => ({
  id: row.id,
  sourceWorkspaceId: row.source_workspace_id,
  workspaceId: row.workspace_id,
  status: row.status,
  withData: row.with_data,
  safe: row.safe,
  report: row.report,
  // An older replica can finish a copy that was ended as lost: then the reason is not true.
  error: row.status === "failed" ? row.error : null,
  createdAt: iso(row.created_at),
  finishedAt: isoOrNull(row.finished_at),
});

/** Copying and removing workspaces, and removing a tenant. */
export function environmentRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;

    app.post(
      "/tenants/:t/workspaces/:w/clones",
      {
        config: {
          access: access.custom(
            "Needs `workspace:write` in the tenant, and `workspace:read` and `deployment:read` in the workspace copied. With data it also needs `data_all:read` and `file:read` there. With `safe` off it also needs `secret:write`, `connection:write` and `data_source:write` there, and `promotion:write` when that workspace is not a dev workspace. When that workspace has roles or bindings of its own, it also needs `role:write` or `binding:write` in the tenant.",
          ),
        },
        schema: {
          summary: "Copy a workspace into a new dev workspace",
          description:
            "The copy is a dev workspace linked to the one it came from, and its triggers start " +
            "paused. It keeps the source's time zone and run limits, and whatever is paused by " +
            "itself there is paused in the copy too. Its failure alert is not copied. With `safe` (the default) it gets no connection, no data source and no " +
            "secret value, so it cannot reach a real system until someone sets it up. With " +
            "`safe` off it gets the source's secret values, connections with their credentials, " +
            "connection group members, and data sources with their passwords. Needs " +
            "`workspace:write` in the tenant, and `workspace:read` and `deployment:read` in the " +
            "source. Copying data also needs `data_all:read` and `file:read` in the source. " +
            "Turning safety off also needs `secret:write`, `connection:write` and " +
            "`data_source:write` in the source, and `promotion:write` there when the source is not " +
            "a dev workspace: a copy of production's credentials asks what a change to production " +
            "asks. When the source has roles or bindings of its own, the copy gets them, so making " +
            "it also needs `role:write` or `binding:write` in the tenant. The copying runs after this answers, and asks these permissions again when it " +
            "starts: read the clone to see how it went.",
          tags: ["tenancy"],
          params: WorkspaceParams,
          body: Type.Object({
            slug: Slug,
            name: Name,
            withData: Type.Optional(Type.Boolean({ default: false })),
            safe: Type.Optional(Type.Boolean({ default: true })),
          }),
          response: { 202: Clone },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const withData = body.withData ?? false;
        const safe = body.safe ?? true;
        await ctx.authorize("workspace:write", { tenantId: params.t });
        const source = await findWorkspace(kernel, params.t, params.w);
        const at = { tenantId: params.t, workspaceId: params.w };
        await ctx.authorize("workspace:read", at);
        // The copy links to the source and promotes there, so this asks what linking to it asks.
        await ctx.authorize("deployment:read", at);
        const original = await db
          .selectFrom("workspace")
          .select(["concurrency_limit", "model_runs_at_once", "time_zone", "type"])
          .where("id", "=", source.id)
          .executeTakeFirstOrThrow();
        if (withData) {
          await ctx.authorize("data_all:read", at);
          await ctx.authorize("file:read", at);
        }
        if (!safe) {
          // The copy gets every credential the source holds, and lets its maker run code with
          // them in a dev workspace. So it asks what binding each of them asks, and, for a
          // workspace that changes only by promotion, what a change there asks. Each is a
          // permission a write asks again, so the copying asks them again when it starts.
          if (original.type !== "dev") await ctx.authorize("promotion:write", at);
          await ctx.authorize("secret:write", at);
          await ctx.authorize("connection:write", at);
          await ctx.authorize("data_source:write", at);
        }

        // Held before anyone can see it, so that the background loop does not take it for lost.
        const cloneId = newId();
        const holds = cloneHolds(kernel);
        await holds.hold(cloneId);
        const making = ctx.mutate(async (trx, audit) => {
          const taken = await trx
            .selectFrom("workspace")
            .select("id")
            .where("tenant_id", "=", params.t)
            .where("slug", "=", body.slug)
            .executeTakeFirst();
          if (taken) {
            throw badRequest("The workspace cannot be created.", [
              { path: "/body/slug", message: "another workspace in this tenant has this slug" },
            ]);
          }
          const workspaceId = newId();
          await trx
            .insertInto("workspace")
            .values({
              id: workspaceId,
              tenant_id: params.t,
              slug: body.slug,
              name: body.name,
              type: "dev",
              linked_workspace_id: source.id,
              active_bundle_id: null,
              // A copy never starts anything by itself until someone says so.
              triggers_paused: true,
              concurrency_limit: original.concurrency_limit,
              model_runs_at_once: original.model_runs_at_once,
              // Its schedules mean the times they mean in the source.
              time_zone: original.time_zone,
            })
            .execute();
          await requireToCloneAccess(kernel, trx, ctx.principal, source, {
            id: workspaceId,
            tenantId: params.t,
          });
          const row = await trx
            .insertInto("workspace_clone")
            .values({
              id: cloneId,
              tenant_id: params.t,
              source_workspace_id: source.id,
              workspace_id: workspaceId,
              // A copy with data waits its turn; one without starts at once.
              status: withData ? "queued" : "running",
              with_data: withData,
              safe,
              report: "{}",
              error: null,
              created_by_type: ctx.principal.type,
              created_by_id: ctx.principal.id,
              finished_at: null,
            })
            .returningAll()
            .executeTakeFirstOrThrow();
          await audit({
            action: "workspace.cloned",
            targetType: "workspace",
            targetId: workspaceId,
            tenantId: params.t,
            workspaceId,
            details: {
              sourceWorkspaceId: source.id,
              slug: body.slug,
              withData,
              // Recorded plainly, because with safety off the copy can act on real systems.
              safety: safe ? "on" : "off",
            },
          });
          return row;
        });
        const clone = await making.catch(async (error) => {
          await holds.release(cloneId);
          throw error;
        });
        void runClone(kernel, ctx.actor, clone.id);
        return reply.code(202).send(toClone(clone));
      },
    );

    app.get(
      "/tenants/:t/workspace-clones",
      {
        config: { access: access.tenant("workspace:read") },
        schema: {
          summary: "Recent clones in a tenant, newest first",
          description:
            "Each copy of a workspace made with `POST .../clones`, with whether it finished.",
          tags: ["tenancy"],
          params: TenantParams,
          response: { 200: listOf(Clone, 50) },
        },
      },
      async ({ params }) => ({
        items: (
          await db
            .selectFrom("workspace_clone")
            .selectAll()
            .where("tenant_id", "=", params.t)
            .orderBy("id", "desc")
            .limit(50)
            .execute()
        ).map(toClone),
      }),
    );

    app.get(
      "/tenants/:t/workspace-clones/:id",
      {
        config: { access: access.tenant("workspace:read") },
        schema: {
          summary: "One clone: whether it finished, and what it copied",
          description:
            "How the copy went. The copying continues after the answer that started it, so read this to see whether it is done.",
          tags: ["tenancy"],
          params: Type.Object({ t: Id, id: Id }),
          response: { 200: Clone },
        },
      },
      async ({ params }) => {
        const row = await db
          .selectFrom("workspace_clone")
          .selectAll()
          .where("tenant_id", "=", params.t)
          .where("id", "=", params.id)
          .executeTakeFirst();
        if (!row) throw notFound("The clone");
        return toClone(row);
      },
    );

    app.delete(
      "/tenants/:t/workspaces/:w",
      {
        config: { access: access.tenant("workspace:write") },
        schema: {
          summary: "Delete a workspace and everything in it",
          description:
            "Its resources, bindings, secrets, run history, custom tables and files are removed " +
            "for good. Send the workspace's slug as `confirm`. Refused while runs are in " +
            "progress, and when its work writes at the same moment: then nothing is deleted, " +
            "and the request can be sent again. A production workspace also needs `workspace_production:write`, which " +
            "no wildcard gives: a role has it only when it lists it by name.",
          tags: ["tenancy"],
          params: WorkspaceParams,
          querystring: Type.Object({ confirm: Type.String() }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, query }, reply) => {
        const workspace = await findWorkspace(kernel, params.t, params.w);
        if (query.confirm !== workspace.slug) {
          throw badRequest("To delete this workspace, send its slug as confirm.");
        }
        const cloning = await db
          .selectFrom("workspace_clone")
          .select("id")
          .where("status", "=", "running")
          .where((eb) =>
            eb.or([eb("workspace_id", "=", params.w), eb("source_workspace_id", "=", params.w)]),
          )
          .executeTakeFirst();
        if (cloning)
          throw conflict(
            "A clone of this workspace is still being made. Try again when it has finished.",
          );
        const production =
          (
            await db
              .selectFrom("workspace")
              .select("type")
              .where("id", "=", params.w)
              .executeTakeFirstOrThrow()
          ).type === "production";
        if (production) {
          await ctx.authorize("workspace_production:write", {
            tenantId: params.t,
            workspaceId: params.w,
          });
        }
        const keys = await deletingOnce("workspace", () =>
          ctx.mutate((trx, audit) =>
            deleteWorkspace(kernel, trx, audit, workspace, { production }),
          ),
        );
        await removeObjects(kernel, keys);
        return reply.code(204).send(null);
      },
    );

    app.post(
      "/tenants/:t/deletion",
      {
        config: { access: access.instance("tenant:write") },
        schema: {
          summary: "Delete a tenant and everything it owns on this instance",
          description:
            "For operators. Every workspace, resource, secret, custom table and file of the " +
            "tenant is removed for good. Export the tenant first if anything should be kept. " +
            "Its audit entries stay, and so do its members' accounts. Send the tenant's slug " +
            "as `confirm`. Refused while runs are in progress, and when its work writes at the " +
            "same moment: then nothing is deleted, and the request can be sent again. When " +
            "the tenant's own database " +
            "cannot be reached the answer is 503 `data_location_unavailable`; send " +
            "`tablesLeftBehind: true` as a second confirmation to delete the tenant anyway, " +
            "leaving its tables in that database, which the entry names.",
          tags: ["tenancy"],
          params: TenantParams,
          body: Type.Object({
            confirm: Type.String(),
            tablesLeftBehind: Type.Optional(Type.Boolean()),
          }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const tenant = await db
          .selectFrom("tenant")
          .select("slug")
          .where("id", "=", params.t)
          .executeTakeFirst();
        if (!tenant) throw notFound("The tenant");
        if (body.confirm !== tenant.slug) {
          throw badRequest("To delete this tenant, send its slug as confirm.");
        }
        const keys = await deletingOnce("tenant", () =>
          ctx.mutate((trx, audit) =>
            deleteTenant(kernel, trx, audit, params.t, {
              ...(body.tablesLeftBehind ? { tablesLeftBehind: true } : {}),
            }),
          ),
        );
        kernel.data.forgetTenant(params.t);
        await removeObjects(kernel, keys);
        return reply.code(204).send(null);
      },
    );
  };
}
