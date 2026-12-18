/**
 * The assistant makes, changes, shares and deletes the person's own dashboards (#380, decision
 * 0010, 3), in the workspace the person has open. A member's dashboard is not a resource: a save
 * writes it at once, with no history, through the code the routes save with
 * (`member-dashboards.ts`), as the person and only with a member's sign-in and `dashboard:write`.
 *
 * - `read_my_dashboards` (`read`) lists the person's own dashboards, or reads one's body.
 * - `save_my_dashboard` (`draft`) makes one, or changes one's title or body: a whole `body` or
 *   its `changes` (#373). It is checked as the dashboard editor's save is. The card shows the diff.
 *   It asks in Ask first and runs in Auto, where Undo puts the dashboard back while nobody saved
 *   it since.
 * - `share_my_dashboard` (`share`) shows it to everyone in the workspace, to groups, or to nobody
 *   else. It always asks, Auto too, and the card names who will see it.
 * - `delete_my_dashboard` (`remove`) always asks, and the card says it cannot be undone.
 *
 * Before a card is drawn (`describe`), each checks what it can without writing; a refusal there is
 * the model's answer, and no card is drawn.
 */
import type { JSONValue } from "@volvel/assistant";
import { type DashboardBody, platformKinds, renderResourceFiles } from "@volvel/manifest";
import { badRequest, conflict } from "../errors.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import {
  checkedDashboard,
  type DashboardRow,
  dashboardGroups,
  dashboardMember,
  deleteDashboard,
  MAX_DASHBOARDS,
  makeDashboard,
  mayMakeDashboard,
  ownDashboard,
  saveDashboard,
} from "../member-dashboards.js";
import { literal } from "../tools/words.js";
import { sayingWhy } from "./control-tools.js";
import { changedLines, followOrder } from "./draft-tools.js";
import { bodyFrom, CHANGES_SCHEMA } from "./patch.js";
import { bounded, RESOURCE_MAX_BYTES } from "./read-tools.js";
import type { AssistantTool, Caller, Summary, ToolSource } from "./tools.js";

/** What every delete card ends with (POLISH-010). */
export const DELETE_NO_UNDO = "Deleting cannot be undone.";
/** What a reader of a shared dashboard may do, as the Share dialog says it. */
export const SHARED_READS =
  "They can look and not change it, and each sees only the rows they may read.";
/** What the person is told of a save made since the card, at Do it. */
export const SAVED_SINCE =
  "This dashboard was saved again since the assistant read it, so nothing was saved. Read it again and propose the change from the new version.";

/**
 * What a dashboard card carries besides its words (#380): which dashboard, and for a save the diff
 * `DiffView` draws and what the proposal read; for a share, who sees it now and after.
 */
export interface DashboardProposal {
  kind: "dashboard";
  /** None for a dashboard not made yet. */
  id: string | null;
  title: string;
  /** The dashboard in the console, once it is there. */
  link: string | null;
  before?: string;
  after?: string;
  beforeLabel?: string;
  afterLabel?: string;
  /** What a save read: the revision, or none for a new one. Undo checks it in Auto. */
  base?: { revision: number | null; create: boolean };
  body?: { before: Record<string, unknown> | null; after: Record<string, unknown> };
  audience?: { now: string; after: string };
}

/** A dashboard's ID, as the tools take it. */
const ID = { type: "string", maxLength: 64 };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The dashboard's address in the console. */
export const dashboardLink = (workspace: WorkspaceRef, id?: string) =>
  `/t/${workspace.tenantId}/workspaces/${workspace.id}/dashboards${id ? `/${id}` : ""}`;

/** A dashboard as YAML, as a resource file holds its body: what the card's diff is of. */
export function dashboardYaml(body: Record<string, unknown> | null): string {
  if (!body) return "";
  const [file] = renderResourceFiles(
    [{ kind: "dashboard", schemaVersion: 3, path: "dashboard", ownership: "ui", body }],
    platformKinds,
  );
  const content = file?.content ?? "";
  // The file's own lines (`schemaVersion`, `body:`) are left out, and the body is moved left.
  const at = content.indexOf("\nbody:\n");
  if (at < 0) return content;
  return content
    .slice(at + "\nbody:\n".length)
    .split("\n")
    .map((line) => line.replace(/^ {2}/, ""))
    .join("\n");
}

const widgetsOf = (body: unknown) =>
  isRecord(body) && Array.isArray(body.widgets) ? body.widgets.length : 0;
const widgetWords = (count: number) => `${count} widget${count === 1 ? "" : "s"}`;
const lines = (count: number) => `${count} line${count === 1 ? "" : "s"}`;

/** `a`, `a and b`, `a, b and c`. */
const listed = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export const dashboardTools: ToolSource = async (kernel, caller, workspace) => {
  // A dashboard is a member's: a key or an end user is offered none of these (#380).
  if (!workspace || caller.principal.type !== "member" || !caller.principal.id) return [];
  // Each tool `needs` its permission in the workspace, and is left out for someone who lacks it
  // there (#390).
  return [
    { ...readTool(kernel, caller, workspace), needs: { any: ["dashboard:read"] } },
    ...writeTools(kernel, caller, workspace).map(
      (tool): AssistantTool => ({ ...tool, needs: { any: ["dashboard:write"] } }),
    ),
  ];
};

/** Who sees a dashboard, in words: everyone, its groups with how many are in each, or only you. */
async function audienceOf(
  kernel: Kernel,
  workspace: WorkspaceRef,
  shared: boolean,
  groups: { id: string; name: string }[],
): Promise<string> {
  if (shared) return `everyone in \`${workspace.slug}\` who may see dashboards`;
  if (groups.length === 0) return "only you";
  const counts = await kernel.db
    .selectFrom("group_member")
    .select(["group_id", (eb) => eb.fn.countAll<string>().as("n")])
    .where(
      "group_id",
      "in",
      groups.map((group) => group.id),
    )
    .groupBy("group_id")
    .execute();
  const count = (id: string) => Number(counts.find((one) => one.group_id === id)?.n ?? 0);
  const said = groups.map((group) => {
    const n = count(group.id);
    return `${literal(group.name)} (${n} member${n === 1 ? "" : "s"})`;
  });
  return `the group${groups.length === 1 ? "" : "s"} ${listed(said)}`;
}

function readTool(kernel: Kernel, caller: Caller, workspace: WorkspaceRef): AssistantTool {
  return {
    name: "read_my_dashboards",
    effect: "read",
    description:
      "Lists the person's own dashboards here, not the workspace's resources: ID, title, widgets, who sees it. With `id`, reads one's body.",
    inputSchema: { type: "object", properties: { id: ID }, additionalProperties: false },
    call: async (input) => {
      const me = dashboardMember(caller.principal);
      await sayingWhy(
        `You may not see the dashboards of \`${workspace.slug}\`: that needs \`dashboard:read\`.`,
        () =>
          caller.authorize("dashboard:read", {
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
          }),
      );
      if (typeof input.id === "string") {
        const row = await ownDashboard(kernel, workspace, input.id, me);
        const groups = await dashboardGroups(kernel, row.id);
        return {
          id: row.id,
          title: row.title,
          shownTo: await audienceOf(kernel, workspace, row.shared, groups),
          revision: row.revision,
          body: bounded(row.body, RESOURCE_MAX_BYTES),
          link: dashboardLink(workspace, row.id),
        } as JSONValue;
      }
      const rows = await kernel.db
        .selectFrom("member_dashboard")
        .select(["id", "title", "body", "shared", "revision", "updated_at"])
        .where("workspace_id", "=", workspace.id)
        .where("member_id", "=", me)
        .orderBy("title")
        .orderBy("id")
        .execute();
      const dashboards = await Promise.all(
        rows.map(async (row) => {
          const description = isRecord(row.body) ? row.body.description : undefined;
          return {
            id: row.id,
            title: row.title,
            ...(typeof description === "string" && description !== "" ? { description } : {}),
            widgets: widgetsOf(row.body),
            shownTo: await audienceOf(
              kernel,
              workspace,
              row.shared,
              await dashboardGroups(kernel, row.id),
            ),
            updatedAt: row.updated_at.toISOString(),
          };
        }),
      );
      return { workspace: workspace.slug, dashboards, most: MAX_DASHBOARDS } as JSONValue;
    },
  };
}

/** A save the tool would make, checked as far as it can be without writing, and its card. */
interface PreparedSave {
  current: DashboardRow | undefined;
  title: string;
  page: DashboardBody & { title: string };
  proposal: DashboardProposal;
  summary: string;
}

function writeTools(kernel: Kernel, caller: Caller, workspace: WorkspaceRef): AssistantTool[] {
  const where = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  /** The person, once they may write dashboards here. */
  const writer = async () => {
    const me = dashboardMember(caller.principal);
    await sayingWhy(
      `You may not make or change dashboards in \`${workspace.slug}\`: that needs \`dashboard:write\`.`,
      () => caller.authorize("dashboard:write", where),
    );
    return me;
  };
  const own = async (input: Record<string, unknown>) =>
    ownDashboard(kernel, workspace, String(input.id), await writer());
  const audienceNow = async (row: DashboardRow) =>
    audienceOf(kernel, workspace, row.shared, await dashboardGroups(kernel, row.id));

  /**
   * Checks a save before it is proposed and writes its card. At Do it, `proposal` is what the card
   * was proposed over: `changes` are applied to the body the person saw.
   */
  const prepareSave = async (
    input: Record<string, unknown>,
    proposal?: DashboardProposal,
  ): Promise<PreparedSave> => {
    const me = await writer();
    const given = typeof input.title === "string" ? input.title.trim() : undefined;
    if (input.id === undefined) {
      await mayMakeDashboard(kernel, workspace, me);
      if (!given) throw badRequest("A new dashboard needs a `title`.");
      if (input.changes !== undefined) {
        throw badRequest("A new dashboard is given as its whole `body`, not `changes`.");
      }
      const body = isRecord(input.body) ? input.body : { widgets: [] };
      const page = await checkedDashboard(kernel, caller, workspace, given, body);
      const count = widgetsOf(page);
      return {
        current: undefined,
        title: given,
        page,
        proposal: {
          kind: "dashboard",
          id: null,
          title: given,
          link: null,
          before: "",
          after: dashboardYaml(page as unknown as Record<string, unknown>),
          beforeLabel: "Nothing yet",
          afterLabel: "The assistant's dashboard",
          base: { revision: null, create: true },
          body: { before: null, after: page as unknown as Record<string, unknown> },
        },
        summary: `Make a dashboard of yours, "${literal(given)}", in \`${workspace.slug}\`, with ${widgetWords(count)}. It is yours alone until you share it.`,
      };
    }
    const current = await own(input);
    const now = current.body as Record<string, unknown>;
    const base = proposal?.body?.before ?? now;
    const title = given ?? current.title;
    const changed =
      input.body !== undefined || input.changes !== undefined
        ? bodyFrom(input, base, "dashboard", (body) => body)
        : base;
    const checked = await checkedDashboard(kernel, caller, workspace, title, changed);
    // In the order of what is there, so a change that only reorders it shows as none (#356).
    const page = followOrder(now, checked) as DashboardBody & { title: string };
    const before = dashboardYaml(now);
    const after = dashboardYaml(page as unknown as Record<string, unknown>);
    const differs = changedLines(before, after);
    const audience = await audienceNow(current);
    const renamed =
      title !== current.title ? ` It is renamed from "${literal(current.title)}".` : "";
    const seen =
      audience === "only you" ? "" : ` It is shown to ${audience}: they see the change at once.`;
    return {
      current,
      title,
      page,
      proposal: {
        kind: "dashboard",
        id: current.id,
        title,
        link: dashboardLink(workspace, current.id),
        before,
        after,
        beforeLabel: `Saved, revision ${current.revision}`,
        afterLabel: "The assistant's change",
        base: { revision: proposal?.base?.revision ?? current.revision, create: false },
        body: { before: base, after: page as unknown as Record<string, unknown> },
      },
      summary:
        differs === 0
          ? `Save your dashboard "${literal(title)}" as it is: nothing in it changes.`
          : `Save your dashboard "${literal(title)}": ${lines(differs)} changed.${renamed}${seen} A dashboard of yours keeps no earlier versions.`,
    };
  };

  const save: AssistantTool = {
    name: "save_my_dashboard",
    effect: "draft",
    permission: "dashboard:write",
    description:
      "Makes one of the person's own dashboards (a `title`; a `body` or none) or changes one (`id`; `title`, `body` or `changes`), checked as its editor saves. No history is kept. `body` as read_my_dashboards gives it: `widgets`, each `id`, `type` (core/stat, core/chart, core/table…), `at` {x,y,w,h} of 12 columns, `config`, `data`.",
    inputSchema: {
      type: "object",
      properties: {
        id: ID,
        title: { type: "string", minLength: 1, maxLength: 100 },
        body: { type: "object", properties: { widgets: { type: "array" } }, required: ["widgets"] },
        changes: CHANGES_SCHEMA,
      },
      additionalProperties: false,
    },
    describe: async (input): Promise<Summary> => {
      const prepared = await prepareSave(input);
      return { summary: prepared.summary, diff: prepared.proposal as unknown as JSONValue };
    },
    call: async (input, options) => {
      const proposal = options?.proposal as DashboardProposal | undefined;
      const prepared = await prepareSave(input, proposal);
      if (!prepared.current) {
        const id = await makeDashboard(
          caller,
          workspace,
          dashboardMember(caller.principal),
          prepared.page,
        );
        return {
          dashboard: { id, title: prepared.title, revision: 1, new: true },
          said: "Made. It is yours alone until you share it.",
          link: dashboardLink(workspace, id),
        } as JSONValue;
      }
      // Saved over what the person saw on the card; without a card, over what is there now.
      const revision = prepared.proposal.base?.revision ?? prepared.current.revision;
      await saveDashboard(
        caller,
        workspace,
        { ...prepared.current, revision },
        { title: prepared.title, body: prepared.page },
        SAVED_SINCE,
      );
      return {
        dashboard: {
          id: prepared.current.id,
          title: prepared.title,
          revision: revision + 1,
          new: false,
        },
        said: "Saved.",
        link: dashboardLink(workspace, prepared.current.id),
      } as JSONValue;
    },
  };

  /** The groups a share names, by name, key or ID, in this tenant; or why not. */
  const groupsNamed = async (names: string[]) => {
    const rows = await kernel.db
      .selectFrom("principal_group")
      .select(["id", "key", "name"])
      .where("tenant_id", "=", workspace.tenantId)
      .orderBy("name")
      .execute();
    const found = names.map((name) => {
      const wanted = name.trim().toLowerCase();
      return rows.find(
        (row) =>
          row.id === name || row.key.toLowerCase() === wanted || row.name.toLowerCase() === wanted,
      );
    });
    const missing = names.filter((_, index) => !found[index]);
    if (missing.length > 0) {
      // The tenant's groups are named only to someone who may read them.
      const known = (await caller.allowed("group:read", { tenantId: workspace.tenantId }))
        ? rows.length > 0
          ? ` Its groups are ${listed(rows.slice(0, 30).map((row) => `"${row.name}"`))}.`
          : " It has no groups."
        : "";
      throw badRequest(
        `This tenant has no group ${listed(missing.map((name) => `"${name}"`))}.${known}`,
      );
    }
    const unique = new Map(
      found.map((row) => [(row as { id: string }).id, row as { id: string; name: string }]),
    );
    return [...unique.values()];
  };

  type Share = { shared: boolean; groups: { id: string; name: string }[] };
  /** What a share sets, from its input. */
  const shareOf = async (input: Record<string, unknown>): Promise<Share> => {
    const names = Array.isArray(input.groups) ? input.groups.map(String) : [];
    if (input.with === "everyone") return { shared: true, groups: [] };
    if (input.with === "only_me") return { shared: false, groups: [] };
    if (names.length === 0) throw badRequest("Name the `groups` to share it with.");
    return { shared: false, groups: await groupsNamed(names) };
  };
  const prepareShare = async (input: Record<string, unknown>) => {
    const current = await own(input);
    const nowGroups = await dashboardGroups(kernel, current.id);
    const next = await shareOf(input);
    const now = await audienceOf(kernel, workspace, current.shared, nowGroups);
    const after = await audienceOf(kernel, workspace, next.shared, next.groups);
    if (now === after) throw conflict(`"${current.title}" is already shown to ${now}.`);
    const summary =
      after === "only you"
        ? `Stop sharing your dashboard "${literal(current.title)}": only you will see it. Now it is shown to ${now}.`
        : `Share your dashboard "${literal(current.title)}" with ${after}. ${SHARED_READS} Now it is shown to ${now}.`;
    const proposal: DashboardProposal = {
      kind: "dashboard",
      id: current.id,
      title: current.title,
      link: dashboardLink(workspace, current.id),
      audience: { now, after },
    };
    return { current, next, after, summary, proposal };
  };

  const share: AssistantTool = {
    name: "share_my_dashboard",
    effect: "share",
    permission: "dashboard:write",
    description:
      "Shows one of the person's own dashboards, read-only, to everyone here, to `groups` by name (replacing its groups), or only to the person again. Always asks.",
    inputSchema: {
      type: "object",
      properties: {
        id: ID,
        with: { enum: ["everyone", "groups", "only_me"] },
        groups: { type: "array", maxItems: 50, items: { type: "string", maxLength: 200 } },
      },
      required: ["id", "with"],
      additionalProperties: false,
    },
    describe: async (input) => {
      const prepared = await prepareShare(input);
      return { summary: prepared.summary, diff: prepared.proposal as unknown as JSONValue };
    },
    call: async (input) => {
      const { current, next, after } = await prepareShare(input);
      await saveDashboard(
        caller,
        workspace,
        current,
        next.shared
          ? { shared: true }
          : { shared: false, sharedWith: next.groups.map((group) => group.id) },
        SAVED_SINCE,
      );
      return {
        dashboard: { id: current.id, title: current.title },
        shownTo: after,
        link: dashboardLink(workspace, current.id),
      } as JSONValue;
    },
  };

  const remove: AssistantTool = {
    name: "delete_my_dashboard",
    effect: "remove",
    permission: "dashboard:write",
    description:
      "Deletes one of the person's own dashboards, for everyone it is shown to. Always asks.",
    inputSchema: {
      type: "object",
      properties: { id: ID },
      required: ["id"],
      additionalProperties: false,
    },
    describe: async (input) => {
      const current = await own(input);
      const audience = await audienceNow(current);
      const also = audience === "only you" ? "" : `, and for ${audience}, who see it now`;
      const proposal: DashboardProposal = {
        kind: "dashboard",
        id: current.id,
        title: current.title,
        link: dashboardLink(workspace, current.id),
      };
      return {
        summary: `Delete your dashboard "${literal(current.title)}", with ${widgetWords(widgetsOf(current.body))}. It is removed for you${also}. No table and no row is touched. ${DELETE_NO_UNDO}`,
        diff: proposal as unknown as JSONValue,
      };
    },
    call: async (input) => {
      const current = await own(input);
      await deleteDashboard(caller, workspace, current);
      return {
        dashboard: { id: current.id, title: current.title },
        deleted: true,
        link: dashboardLink(workspace),
      } as JSONValue;
    },
  };

  return [save, share, remove];
}

/**
 * Undoes a save Auto made by itself (#380): a dashboard it made is deleted, and one it changed
 * gets back the title and body it had, as the person saved them. Only while nobody saved it
 * since, so someone's later work is never lost. Gives where to go next.
 */
export async function undoDashboardSave(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef,
  proposal: DashboardProposal,
  saved: { id: string; revision: number },
): Promise<string> {
  const me = dashboardMember(caller.principal);
  await caller.authorize("dashboard:write", {
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
  });
  const words =
    "This dashboard was saved again since the assistant saved it, so Undo would lose that work. Open it to change it there.";
  const current = await ownDashboard(kernel, workspace, saved.id, me);
  if (current.revision !== saved.revision) throw conflict(words);
  if (proposal.base?.create) {
    await deleteDashboard(caller, workspace, current, saved.revision, words);
    return dashboardLink(workspace);
  }
  const before = proposal.body?.before;
  if (!before) throw conflict("This change has nothing to go back to.");
  // What the person had saved, as they saved it: it was checked when it was saved.
  await saveDashboard(
    caller,
    workspace,
    current,
    {
      title: typeof before.title === "string" ? before.title : current.title,
      body: before as unknown as DashboardBody,
    },
    words,
  );
  return dashboardLink(workspace, current.id);
}
