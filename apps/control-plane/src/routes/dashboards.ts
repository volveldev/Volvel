import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { DashboardBody } from "@volvel/manifest";
import { Type } from "typebox";
import { conflict, notFound } from "../kernel/errors.js";
import { access, type RequestContext, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import {
  checkedDashboard,
  dashboardMember,
  deleteDashboard,
  MAX_DASHBOARDS,
  makeDashboard,
  openTo,
  ownDashboard,
  ownerLeft,
  SAVED_ELSEWHERE,
  saveDashboard,
  takeOverDashboard,
} from "../kernel/member-dashboards.js";
import { unknownTables } from "../kernel/pages.js";
import { AnyObject, Id, iso, NoContent, NullableString, Time, WorkspaceParams } from "./shared.js";

const Summary = Type.Object({
  id: Id,
  title: Type.String(),
  description: Type.Optional(
    Type.String({ description: "What the dashboard is for, from its body." }),
  ),
  mine: Type.Boolean({ description: "False for a dashboard another member shared." }),
  owner: Type.String({ description: "Whose it is: their name, or their email." }),
  ownerLeft: Type.Boolean({
    description:
      "Whether its owner is no longer a member of the tenant. Nobody can change or delete it " +
      "until someone takes it over.",
  }),
  mayTakeOver: Type.Boolean({ description: "Whether the caller can take it over now." }),
  shared: Type.Boolean({
    description: "Shown to everyone in the workspace who may see dashboards.",
  }),
  sharedWith: Type.Array(Type.Object({ id: Id, name: Type.String() }), {
    description: "Groups of members it is shown to, when it is not shown to everyone.",
  }),
  revision: Type.Integer(),
  updatedAt: Time,
  kind: Type.Union([Type.Literal("member"), Type.Literal("resource")], {
    description:
      "`member` for a dashboard a member keeps. `resource` for one the workspace keeps as a " +
      "resource: deployed, promoted, and changed where resources are.",
  }),
  path: Type.Union([NullableString], { description: "For a resource: its path." }),
  ownership: Type.Optional(
    Type.Union([Type.Literal("ui"), Type.Literal("code"), Type.Null()], {
      description:
        "For a resource: `code` when the repository keeps it, `ui` when it is changed in the console.",
    }),
  ),
});
const Dashboard = Type.Object({
  ...Summary.properties,
  problems: Type.Optional(
    Type.Array(Type.Object({ path: Type.String(), message: Type.String() }), {
      description:
        "What a member's dashboard names that the workspace does not have, such as a table that is " +
        "not there. It is kept as it is, and drawn as waiting.",
    }),
  ),
  body: Type.Unsafe<Record<string, unknown>>({
    ...AnyObject,
    description: "The dashboard: its filters and its widgets. See the `dashboard` schema.",
  }),
});
const Params = Type.Object({ ...WorkspaceParams.properties, d: Id });

/** A member's own dashboards in a workspace. */
export function dashboardRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w/dashboards";

    /** A dashboard is a member's. A key or an end user has none. */
    const member = (ctx: RequestContext): string => dashboardMember(ctx.principal);
    const rows = (workspace: WorkspaceRef) =>
      db
        .selectFrom("member_dashboard")
        .innerJoin("member", "member.id", "member_dashboard.member_id")
        .select([
          "member_dashboard.id",
          "member_dashboard.member_id",
          "member_dashboard.title",
          "member_dashboard.body",
          "member_dashboard.shared",
          "member_dashboard.revision",
          "member_dashboard.updated_at",
          "member.name as owner_name",
          "member.email as owner_email",
          ownerLeft.as("owner_left"),
        ])
        .where("member_dashboard.workspace_id", "=", workspace.id);
    type Row = Awaited<ReturnType<ReturnType<typeof rows>["execute"]>>[number];
    /** The groups each dashboard is shared with. */
    const sharesOf = async (ids: string[]) => {
      const found =
        ids.length === 0
          ? []
          : await db
              .selectFrom("dashboard_share")
              .innerJoin("principal_group", "principal_group.id", "dashboard_share.group_id")
              .select([
                "dashboard_share.dashboard_id",
                "principal_group.id",
                "principal_group.name",
              ])
              .where("dashboard_share.dashboard_id", "in", ids)
              .orderBy("principal_group.name")
              .execute();
      return (id: string) =>
        found
          .filter((one) => one.dashboard_id === id)
          .map((one) => ({ id: one.id, name: one.name }));
    };
    /** What the dashboard says it is for, when it says. */
    const describing = (body: unknown) => {
      const description = (body as { description?: unknown } | null)?.description;
      return typeof description === "string" && description !== "" ? { description } : {};
    };
    /**
     * Whether the caller can take over a dashboard whose owner left: a member of the tenant who
     * holds both permissions. Asked only when `rows` has such a one.
     */
    const mayTakeOver = async (ctx: RequestContext, me: string, rows: Row[]) => {
      if (!rows.some((row) => row.owner_left)) return false;
      const { tenantId, id: workspaceId } = ctx.workspace as WorkspaceRef;
      const at = { tenantId, workspaceId };
      if (!(await ctx.allowed("dashboard:write", at))) return false;
      if (!(await ctx.allowed("workspace:write", at))) return false;
      const here = await db
        .selectFrom("tenant_member")
        .select("member_id")
        .where("tenant_id", "=", tenantId)
        .where("member_id", "=", me)
        .executeTakeFirst();
      return here !== undefined;
    };
    const summary = (
      row: Row,
      me: string,
      sharedWith: { id: string; name: string }[],
      mayTake: boolean,
    ) => ({
      kind: "member" as const,
      path: null,
      id: row.id,
      title: row.title,
      ...describing(row.body),
      mine: row.member_id === me,
      owner: row.owner_name || row.owner_email,
      ownerLeft: row.owner_left,
      mayTakeOver: row.owner_left && mayTake,
      shared: row.shared,
      sharedWith,
      revision: row.revision,
      updatedAt: iso(row.updated_at),
    });
    /** What a member's dashboard holds, as a dashboard of now. */
    const bodyOf = (row: { body: unknown }): DashboardBody => row.body as unknown as DashboardBody;
    const whole = async (ctx: RequestContext, workspace: WorkspaceRef, row: Row, me: string) => ({
      ...summary(row, me, (await sharesOf([row.id]))(row.id), await mayTakeOver(ctx, me, [row])),
      body: bodyOf(row) as unknown as Record<string, unknown>,
      problems: await unknownTables(kernel, workspace, bodyOf(row)),
    });
    /** The dashboards the workspace keeps as resources. Whoever may see dashboards sees them. */
    const kept = (workspace: WorkspaceRef) =>
      db
        .selectFrom("resource")
        .select(["id", "path", "title", "body", "ownership", "updated_at"])
        .where("workspace_id", "=", workspace.id)
        .where("kind", "=", "dashboard");
    type Kept = Awaited<ReturnType<ReturnType<typeof kept>["execute"]>>[number];
    const keptSummary = (row: Kept) => ({
      kind: "resource" as const,
      path: row.path,
      ownership: row.ownership === "code" ? ("code" as const) : ("ui" as const),
      id: row.id,
      title: row.title || (row.body as { title?: string }).title || row.path,
      ...describing(row.body),
      mine: false,
      owner: "The workspace",
      ownerLeft: false,
      mayTakeOver: false,
      shared: true,
      sharedWith: [],
      revision: 1,
      updatedAt: iso(row.updated_at),
    });
    /** A dashboard by its ID, whoever keeps it, as far as the caller may see it. */
    const open = async (workspace: WorkspaceRef, id: string, me: string) => {
      const mine = await rows(workspace)
        .where("member_dashboard.id", "=", id)
        .where(openTo(me))
        .executeTakeFirst();
      if (mine) return { member: mine, body: bodyOf(mine) };
      const resource = await kept(workspace).where("id", "=", id).executeTakeFirst();
      if (resource) return { resource, body: resource.body as unknown as DashboardBody };
      throw notFound("The dashboard");
    };
    /** A dashboard the caller may see: their own, or one shared with them. */
    const visible = async (workspace: WorkspaceRef, id: string, me: string) => {
      const row = await rows(workspace)
        .where("member_dashboard.id", "=", id)
        .where(openTo(me))
        .executeTakeFirst();
      if (!row) throw notFound("The dashboard");
      return row;
    };
    app.get(
      base,
      {
        config: { access: access.workspace("dashboard:read") },
        schema: {
          summary: "The caller's dashboards in a workspace, and those shared with them",
          description: "Each dashboard the caller may open, with its title.",
          tags: ["dashboards"],
          params: WorkspaceParams,
          response: {
            200: Type.Object(
              {
                items: Type.Array(Summary),
                mayCreate: Type.Boolean({
                  description:
                    "Whether the caller may make a dashboard here: whether they hold `dashboard:write`.",
                }),
              },
              { description: "Every one there is. The list has no cursor." },
            ),
          },
        },
      },
      async ({ ctx }) => {
        const me = member(ctx);
        const found = await rows(ctx.workspace as WorkspaceRef)
          .where(openTo(me))
          .orderBy("member_dashboard.title")
          .orderBy("member_dashboard.id")
          .execute();
        const shares = await sharesOf(found.map((row) => row.id));
        const mayTake = await mayTakeOver(ctx, me, found);
        const resources = await kept(ctx.workspace as WorkspaceRef)
          .orderBy("path")
          .execute();
        return {
          items: [
            ...resources.map(keptSummary),
            ...found.map((row) => summary(row, me, shares(row.id), mayTake)),
          ],
          mayCreate: await ctx.allowed("dashboard:write", {
            tenantId: (ctx.workspace as WorkspaceRef).tenantId,
            workspaceId: (ctx.workspace as WorkspaceRef).id,
          }),
        };
      },
    );

    app.post(
      base,
      {
        config: { access: access.workspace("dashboard:write") },
        schema: {
          summary: "Make a dashboard",
          description:
            `It starts empty and belongs to the member who made it. A member may keep ${MAX_DASHBOARDS} ` +
            "in one workspace.",
          tags: ["dashboards"],
          params: WorkspaceParams,
          body: Type.Object({ title: Type.String({ minLength: 1, maxLength: 100 }) }),
          response: { 201: Dashboard },
        },
      },
      async ({ ctx, body }, reply) => {
        const me = member(ctx);
        const workspace = ctx.workspace as WorkspaceRef;
        const title = body.title.trim();
        const page = await checkedDashboard(kernel, ctx, workspace, title, { widgets: [] });
        const id = await makeDashboard(ctx, workspace, me, page);
        return reply
          .code(201)
          .send(await whole(ctx, workspace, await visible(workspace, id, me), me));
      },
    );

    app.get(
      `${base}/:d`,
      {
        config: { access: access.workspace("dashboard:read") },
        schema: {
          summary: "One dashboard, with its filters and widgets",
          description:
            "The caller's own, one another member shared, or one the workspace keeps as a resource.",
          tags: ["dashboards"],
          params: Params,
          response: { 200: Dashboard },
        },
      },
      async ({ ctx, params }) => {
        const me = member(ctx);
        const workspace = ctx.workspace as WorkspaceRef;
        const found = await open(workspace, params.d, me);
        if (found.member) return whole(ctx, workspace, found.member, me);
        return {
          ...keptSummary(found.resource),
          body: found.body as unknown as Record<string, unknown>,
        };
      },
    );

    app.put(
      `${base}/:d`,
      {
        config: { access: access.workspace("dashboard:write") },
        schema: {
          summary: "Save a dashboard",
          description:
            "Only the member whose it is. `body` is the dashboard: see the `dashboard` " +
            "schema. A widget whose query is SQL written in it needs `sql:read` of whoever " +
            "saves. `shared` shows it, read-only, to everyone in the workspace " +
            "who may see dashboards: each of them is given only the rows they may read. Send " +
            "`revision` back to be told if it was saved elsewhere in between.",
          tags: ["dashboards"],
          params: Params,
          body: Type.Object({
            title: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
            body: Type.Optional(AnyObject),
            shared: Type.Optional(Type.Boolean()),
            sharedWith: Type.Optional(
              Type.Array(Id, {
                maxItems: 50,
                uniqueItems: true,
                description: "Groups of members to show it to. Replaces the groups it had.",
              }),
            ),
            revision: Type.Optional(Type.Integer({ minimum: 1 })),
          }),
          response: { 200: Dashboard },
        },
      },
      async ({ ctx, params, body }) => {
        const me = member(ctx);
        const workspace = ctx.workspace as WorkspaceRef;
        const current = await ownDashboard(kernel, workspace, params.d, me);
        if (body.revision !== undefined && body.revision !== current.revision) {
          throw conflict(SAVED_ELSEWHERE);
        }
        const title = body.title?.trim() ?? current.title;
        const page =
          body.body === undefined
            ? undefined
            : await checkedDashboard(kernel, ctx, workspace, title, body.body);
        await saveDashboard(ctx, workspace, current, {
          title,
          body: page,
          shared: body.shared,
          sharedWith: body.sharedWith,
        });
        return whole(ctx, workspace, await visible(workspace, params.d, me), me);
      },
    );

    app.post(
      `${base}/:d/take-over`,
      {
        config: { access: access.workspace("dashboard:write") },
        schema: {
          summary: "Take over a dashboard whose owner was removed",
          description:
            "The dashboard becomes the caller's. Its owner must no longer be a member of the " +
            "tenant, and the dashboard must be shared with the caller. Also needs " +
            "`workspace:write`. Who sees it and its ID stay the same. The earlier owner does not " +
            "get it back, also when they are added to the tenant again. The audit entry " +
            "names the earlier owner by ID.",
          tags: ["dashboards"],
          params: Params,
          response: { 200: Dashboard },
        },
      },
      async ({ ctx, params }) => {
        await ctx.authorize("workspace:write", { tenantId: params.t, workspaceId: params.w });
        const [me, workspace] = [member(ctx), ctx.workspace as WorkspaceRef];
        await takeOverDashboard(ctx, workspace, params.d, me);
        return whole(ctx, workspace, await visible(workspace, params.d, me), me);
      },
    );

    app.delete(
      `${base}/:d`,
      {
        config: { access: access.workspace("dashboard:write") },
        schema: {
          summary: "Delete a dashboard",
          description: "Only the member whose it is. No table and no row is touched.",
          tags: ["dashboards"],
          params: Params,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const me = member(ctx);
        const workspace = ctx.workspace as WorkspaceRef;
        await deleteDashboard(ctx, workspace, await ownDashboard(kernel, workspace, params.d, me));
        return reply.code(204).send(null);
      },
    );
  };
}
