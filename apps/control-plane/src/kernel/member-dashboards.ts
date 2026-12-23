/**
 * A member's own dashboards (`member_dashboard`): checked, made, saved, shared and deleted. The
 * routes (`routes/dashboards.ts`) and the assistant's tools (`assistant/dashboard-tools.ts`, #380)
 * both write through here, so both check and audit alike (POLISH-013). They are not resources:
 * each save writes the row, with no history, and only the member whose it is changes it.
 */
import { newId, sql } from "@volvel/db";
import { checkDashboard, type DashboardBody, dashboardKind } from "@volvel/manifest";
import { checkQuery, QueryRefused } from "@volvel/sql";
import type { Audit, Trx } from "./audit.js";
import { badRequest, conflict, forbiddenBecause, HttpError, notFound } from "./errors.js";
import type { RequestContext, WorkspaceRef } from "./http.js";
import type { Kernel } from "./kernel.js";
import { requireStanding } from "./pages/standing.js";
import { workspaceTables } from "./pages.js";
import { workspaceWidgets } from "./widgets.js";

/** The most dashboards one member may keep in one workspace. */
export const MAX_DASHBOARDS = 20;

/** What writes a dashboard: the person's checks, and their audited change. */
type Writer = Pick<RequestContext, "principal" | "authorize" | "mutate">;

/** What a save was told it changes, and what it was saved over. */
export interface DashboardChange {
  title?: string | undefined;
  body?: DashboardBody | undefined;
  shared?: boolean | undefined;
  sharedWith?: string[] | undefined;
}

/** The words of a save refused because another was made in between. */
export const SAVED_ELSEWHERE =
  "This dashboard was saved somewhere else since you opened it. Open it again.";

/** The member a dashboard belongs to: the caller. A key or an end user has none. */
export function dashboardMember(principal: RequestContext["principal"]): string {
  if (principal.type !== "member" || !principal.id) {
    throw forbiddenBecause("Dashboards belong to a member, so this needs a member's sign-in.");
  }
  return principal.id;
}

/** Whether a dashboard is open to a member: theirs, shared with everyone, or with a group of theirs. */
export const openTo = (me: string) =>
  sql<boolean>`(
    member_dashboard.member_id = ${me}
    or member_dashboard.shared
    or exists (
      select 1 from dashboard_share s
      join group_member g on g.group_id = s.group_id
      where s.dashboard_id = member_dashboard.id and g.member_id = ${me}
    )
  )`;

/**
 * The caller's own dashboard, to change: not found when it is not there or not open to them;
 * refused when it is another's, shared with them.
 */
export async function ownDashboard(
  kernel: Kernel,
  workspace: WorkspaceRef,
  id: string,
  me: string,
) {
  const row = await kernel.db
    .selectFrom("member_dashboard")
    .select(["id", "member_id", "title", "body", "shared", "revision", "updated_at"])
    .where("workspace_id", "=", workspace.id)
    .where("id", "=", id)
    .where(openTo(me))
    .executeTakeFirst();
  if (!row) throw notFound("The dashboard");
  if (row.member_id !== me) {
    throw forbiddenBecause("Only the member whose dashboard this is may change it.");
  }
  return row;
}
export type DashboardRow = Awaited<ReturnType<typeof ownDashboard>>;

/** Whether a dashboard's owner is no longer a member of its tenant. A suspended one still is. */
export const ownerLeft = sql<boolean>`not exists (
    select 1 from tenant_member owner
    where owner.tenant_id = member_dashboard.tenant_id
      and owner.member_id = member_dashboard.member_id
  )`;

/**
 * Makes a dashboard the caller's when its owner is no longer a member of the tenant: until then
 * nobody can change it or delete it. It has to be open to the caller, so one that its owner kept
 * to themselves stays not found. Who it is shown to stays, and so does its ID. The limit of
 * dashboards does not count here: the workspace has the dashboard already.
 */
export async function takeOverDashboard(
  writer: Writer,
  workspace: WorkspaceRef,
  id: string,
  me: string,
): Promise<void> {
  await writer.mutate(async (trx, audit) => {
    const row = await trx
      .selectFrom("member_dashboard")
      .select(["id", "member_id", "title", "revision", ownerLeft.as("owner_left")])
      .where("workspace_id", "=", workspace.id)
      .where("id", "=", id)
      .where(openTo(me))
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw notFound("The dashboard");
    if (row.member_id === me) throw conflict("This dashboard is yours already.");
    if (!row.owner_left) {
      throw conflict(
        "The owner of this dashboard is still a member of this tenant. You can take over a dashboard only after its owner is removed.",
      );
    }
    // An operator with a grant acts here and is not a member: it would again belong to nobody here.
    const member = await trx
      .selectFrom("tenant_member")
      .select("member_id")
      .where("tenant_id", "=", workspace.tenantId)
      .where("member_id", "=", me)
      .executeTakeFirst();
    if (!member) {
      throw forbiddenBecause("Only a member of this tenant can take over a dashboard.");
    }
    await trx
      .updateTable("member_dashboard")
      .set({ member_id: me, revision: row.revision + 1, updated_at: new Date() })
      .where("id", "=", id)
      .execute();
    await audit({
      action: "dashboard.taken_over",
      targetType: "dashboard",
      targetId: id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: { title: row.title, earlierOwnerId: row.member_id },
    });
  });
}

/** The groups a dashboard is shown to, by name. */
export async function dashboardGroups(kernel: Kernel, id: string) {
  return kernel.db
    .selectFrom("dashboard_share")
    .innerJoin("principal_group", "principal_group.id", "dashboard_share.group_id")
    .select(["principal_group.id", "principal_group.name"])
    .where("dashboard_share.dashboard_id", "=", id)
    .orderBy("principal_group.name")
    .execute();
}

/**
 * Checks what a dashboard is to hold, as the writer, and gives it back as it will be kept: the
 * `dashboard` schema, the workspace's tables and widgets, SQL typed in a widget (`sql:read`) and a
 * data source's table (`data_source:read`).
 */
export async function checkedDashboard(
  kernel: Kernel,
  writer: Pick<RequestContext, "principal" | "authorize">,
  workspace: WorkspaceRef,
  title: string,
  given: unknown,
): Promise<DashboardBody & { title: string }> {
  const result = kernel.kinds.validateManifest({
    kind: "dashboard",
    schemaVersion: dashboardKind.schemaVersion,
    path: "dashboard",
    ownership: "ui",
    body: given,
  });
  const tables = await workspaceTables(kernel, workspace);
  const issues = result.ok
    ? // A member's dashboard is kept while it is being made: a widget still waiting for
      // its source is saved, and drawn as waiting. It is never deployed.
      checkDashboard(
        result.value.body as unknown as DashboardBody,
        (path) => tables.get(path),
        await workspaceWidgets(kernel.db, workspace.id),
        { incomplete: true },
      )
    : result.issues;
  if (issues.length > 0) throw badRequest("The dashboard is not valid.", issues);
  const body = given as DashboardBody;
  const written = body.widgets.flatMap((widget, index) =>
    Object.entries(widget.data ?? {}).flatMap(([name, input]) =>
      "sql" in input.source ? [{ sql: input.source.sql, at: `${index}/data/${name}` }] : [],
    ),
  );
  // SQL typed into a widget is SQL typed, and a data source's table is read through it: whoever
  // saves it must hold what each asks.
  await requireStanding(kernel, writer, workspace, [
    { kind: "dashboard", path: "dashboard", body: given },
  ]);
  for (const one of written) {
    try {
      await checkQuery(one.sql, { schema: "q", tables: new Set(), anyTable: true });
    } catch (error) {
      if (!(error instanceof QueryRefused)) throw error;
      throw badRequest("The dashboard is not valid.", [
        { path: `/body/widgets/${one.at}/source/sql`, message: error.message },
      ]);
    }
  }
  return { ...body, title };
}

/** How many dashboards the member keeps in the workspace. */
async function heldBy(db: Trx | Kernel["db"], workspace: WorkspaceRef, me: string) {
  const held = await db
    .selectFrom("member_dashboard")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("workspace_id", "=", workspace.id)
    .where("member_id", "=", me)
    .executeTakeFirstOrThrow();
  return Number(held.n);
}

/** The refusal of a member who keeps as many dashboards as they may. */
const limitReached = () =>
  new HttpError(
    409,
    "limit_reached",
    `A member can keep ${MAX_DASHBOARDS} dashboards in a workspace. Delete one first.`,
  );

/** Refuses, before anything is written, a member who may make no more dashboards here. */
export async function mayMakeDashboard(kernel: Kernel, workspace: WorkspaceRef, me: string) {
  if ((await heldBy(kernel.db, workspace, me)) >= MAX_DASHBOARDS) throw limitReached();
}

/** Makes a dashboard of the member's, with a body already checked. Gives its ID. */
export async function makeDashboard(
  writer: Writer,
  workspace: WorkspaceRef,
  me: string,
  page: DashboardBody & { title: string },
): Promise<string> {
  const id = newId();
  await writer.mutate(async (trx, audit) => {
    if ((await heldBy(trx, workspace, me)) >= MAX_DASHBOARDS) throw limitReached();
    await trx
      .insertInto("member_dashboard")
      .values({
        id,
        tenant_id: workspace.tenantId,
        workspace_id: workspace.id,
        member_id: me,
        title: page.title,
        body: JSON.stringify(page),
      })
      .execute();
    await audit({
      action: "dashboard.created",
      targetType: "dashboard",
      targetId: id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: { title: page.title },
    });
  });
  return id;
}

/**
 * Saves a change to a dashboard over the revision `current` has: a second save at once, or one
 * made since, is refused with `elsewhere`. The body is already checked. Sharing with groups
 * replaces the groups it had.
 */
export async function saveDashboard(
  writer: Writer,
  workspace: WorkspaceRef,
  current: Pick<DashboardRow, "id" | "title" | "shared" | "revision">,
  change: DashboardChange,
  elsewhere = SAVED_ELSEWHERE,
): Promise<void> {
  const title = change.title ?? current.title;
  await writer.mutate(async (trx, audit) => {
    // Only the save that read the revision now stored may write: a second one at once is refused.
    const saved = await trx
      .updateTable("member_dashboard")
      .set({
        title,
        ...(change.body ? { body: JSON.stringify(change.body) } : {}),
        ...(change.shared !== undefined ? { shared: change.shared } : {}),
        revision: current.revision + 1,
        updated_at: new Date(),
      })
      .where("id", "=", current.id)
      .where("revision", "=", current.revision)
      .executeTakeFirst();
    if (Number(saved.numUpdatedRows) === 0) throw conflict(elsewhere);
    if (change.sharedWith !== undefined) await shareWithGroups(trx, workspace, current.id, change);
    await audit({
      action:
        change.shared !== undefined && change.shared !== current.shared
          ? change.shared
            ? "dashboard.shared"
            : "dashboard.unshared"
          : change.sharedWith !== undefined
            ? "dashboard.shared_with_groups"
            : "dashboard.saved",
      targetType: "dashboard",
      targetId: current.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: {
        title,
        ...(change.sharedWith !== undefined ? { sharedWith: change.sharedWith } : {}),
      },
    });
  });
}

async function shareWithGroups(
  trx: Trx,
  workspace: WorkspaceRef,
  id: string,
  change: DashboardChange,
): Promise<void> {
  const wanted = change.sharedWith ?? [];
  const groups =
    wanted.length === 0
      ? []
      : await trx
          .selectFrom("principal_group")
          .select("id")
          .where("tenant_id", "=", workspace.tenantId)
          .where("id", "in", wanted)
          .execute();
  if (groups.length !== wanted.length) {
    throw badRequest("Share it with groups of members of this tenant.", [
      { path: "/sharedWith", message: "names a group that is not one of this tenant's" },
    ]);
  }
  await trx.deleteFrom("dashboard_share").where("dashboard_id", "=", id).execute();
  if (groups.length > 0) {
    await trx
      .insertInto("dashboard_share")
      .values(
        groups.map((group) => ({
          dashboard_id: id,
          group_id: group.id,
          tenant_id: workspace.tenantId,
        })),
      )
      .execute();
  }
}

/**
 * Deletes a dashboard. With `revision`, only while it is still that revision: an Undo never
 * removes what someone saved since.
 */
export async function deleteDashboard(
  writer: Writer,
  workspace: WorkspaceRef,
  current: Pick<DashboardRow, "id" | "title">,
  revision?: number,
  elsewhere = SAVED_ELSEWHERE,
): Promise<void> {
  await writer.mutate(async (trx: Trx, audit: Audit) => {
    const gone = await trx
      .deleteFrom("member_dashboard")
      .where("id", "=", current.id)
      .$if(revision !== undefined, (q) => q.where("revision", "=", revision as number))
      .executeTakeFirst();
    if (revision !== undefined && Number(gone.numDeletedRows) === 0) throw conflict(elsewhere);
    await audit({
      action: "dashboard.deleted",
      targetType: "dashboard",
      targetId: current.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: { title: current.title },
    });
  });
}
