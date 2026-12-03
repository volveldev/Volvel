import { newId } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type DashboardProposal,
  DELETE_NO_UNDO,
  dashboardTools,
  dashboardYaml,
  SAVED_SINCE,
  undoDashboardSave,
} from "./kernel/assistant/dashboard-tools.js";
import {
  type AssistantTool,
  assistantCaller,
  type Caller,
  GATE,
  gateOf,
  offeredTo,
} from "./kernel/assistant/tools.js";
import { mutate } from "./kernel/audit.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden, type HttpError } from "./kernel/errors.js";
import type { RequestContext, WorkspaceRef } from "./kernel/http.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant makes, changes, shares and deletes a person's own dashboards (#380): through the
 * routes' own code, as the person, audited via the assistant. A save asks in Ask first and runs
 * in Auto, with Undo; sharing and deleting always ask (owner, 2026-12-03).
 */

const PASSWORD = "a-good-long-password";
const CONVERSATION = "01a1e7f7-0000-7000-8000-0000000c0380";
let t: TestApp;
let tenant: string;
let dev: string;
let group: string;
const people: Record<string, string> = {};
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const workspace = (): WorkspaceRef => ({ id: dev, tenantId: tenant, slug: "dev" });

const stat = (id: string, title: string) => ({
  id,
  type: "core/stat",
  title,
  at: { x: 0, y: 0, w: 3, h: 3 },
  data: {
    value: { source: { visual: { table: "orders", measures: [{ fn: "count", as: "n" }] } } },
  },
});

/** The person as the assistant calls the tools: their checks, and writes marked as its own. */
const callerOf = (who: string, principalType: "member" | "service_account" = "member"): Caller => {
  const principal = { type: principalType, id: people[who] as string };
  const own: Caller = {
    principal,
    allowed: async (permission, target) =>
      (await check(t.db, principal, permission, target)).allowed,
    allowedMany: async (permission, targets) =>
      (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
    authorize: async (permission, target) => {
      if (!(await check(t.db, principal, permission, target)).allowed) throw forbidden(permission);
    },
    mutate: (change) => mutate(t.db, { principal }, change),
  };
  return assistantCaller(own as unknown as RequestContext, {
    conversationId: CONVERSATION,
    actionId: "01a1e7f7-0000-7000-8000-0000000a0380",
  });
};
/** The tools as the person is offered them: less those they can never use here (#390). */
const toolsOf = async (who: string) => {
  const caller = callerOf(who);
  return offeredTo(
    t.kernel,
    caller,
    workspace(),
    await dashboardTools(t.kernel, caller, workspace()),
  );
};
const tool = async (who: string, name: string): Promise<AssistantTool> => {
  const found = (await toolsOf(who)).find((one) => one.name === name);
  if (!found) throw new Error(`${who} is not offered ${name}`);
  return found;
};
const describeOf = async (who: string, name: string, input: Record<string, unknown>) => {
  const said = await (await tool(who, name)).describe?.(input);
  return {
    summary: said?.summary ?? "",
    diff: said?.diff as unknown as DashboardProposal,
  };
};
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error("It was not refused.");
};
const audited = (action: string, targetId: string) =>
  t.db
    .selectFrom("audit_entry")
    .select(["details"])
    .where("action", "=", action)
    .where("tenant_id", "=", tenant)
    .where("target_id", "=", targetId)
    .orderBy("occurred_at", "desc")
    .executeTakeFirst();
const row = (id: string) =>
  t.db.selectFrom("member_dashboard").selectAll().where("id", "=", id).executeTakeFirst();

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "dsh", name: "Dsh", addCreator: true })).body.id;
  dev = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  for (const [name, role] of [
    ["ada", roles.tenant_admin],
    ["bo", roles.tenant_admin],
    ["vic", roles.viewer],
  ] as const) {
    const made = await t.admin.post(`/tenants/${tenant}/members`, {
      email: `${name}@dsh.example`,
      name,
      password: PASSWORD,
      bindings: [{ roleId: role }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    people[name] = made.body.id;
  }
  await t.admin.put(`${ws()}/drafts/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { item: { type: "text" } } },
  });
  const deployed = await t.admin.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
  group = newId();
  await t.db
    .insertInto("principal_group")
    .values({ id: group, tenant_id: tenant, name: "Front desk" })
    .execute();
  await t.db
    .insertInto("group_member")
    .values([
      { group_id: group, member_id: people.bo as string },
      { group_id: group, member_id: people.vic as string },
    ])
    .execute();
});
afterAll(async () => {
  await t?.stop();
});

describe("the gate", () => {
  test("a save asks in Ask first and runs in Auto; a share and a delete always ask", () => {
    expect(GATE.ask_first.share).toBe("asks");
    expect(GATE.auto.share).toBe("asks");
    expect(gateOf({ effect: "draft" }, "auto")).toBe("runs");
    expect(gateOf({ effect: "draft" }, "ask_first")).toBe("waits");
    expect(gateOf({ effect: "share" }, "auto", new Set(["anything"]))).toBe("waits");
    expect(gateOf({ effect: "remove" }, "auto")).toBe("waits");
  });

  test("offered to a member with dashboard:write, each with its effect and a lean schema", async () => {
    const offered = await toolsOf("ada");
    expect(offered.map((one) => [one.name, one.effect])).toEqual([
      ["read_my_dashboards", "read"],
      ["save_my_dashboard", "draft"],
      ["share_my_dashboard", "share"],
      ["delete_my_dashboard", "remove"],
    ]);
    for (const one of offered) expect(JSON.stringify(one.inputSchema)).not.toMatch(/"title":"/);
    // A viewer may not write dashboards; a key has none of its own; no workspace, no tools.
    expect((await toolsOf("vic")).map((one) => one.name)).not.toContain("save_my_dashboard");
    expect(await dashboardTools(t.kernel, callerOf("ada", "service_account"), workspace())).toEqual(
      [],
    );
    expect(await dashboardTools(t.kernel, callerOf("ada"), undefined)).toEqual([]);
  });
});

describe("making and changing", () => {
  let id: string;

  test("a new dashboard: the card shows it whole; Do it makes it, audited via the assistant", async () => {
    const input = { title: "Orders", body: { widgets: [stat("count", "Orders")] } };
    const { summary, diff } = await describeOf("ada", "save_my_dashboard", input);
    expect(summary).toBe(
      'Make a dashboard of yours, "Orders", in `dev`, with 1 widget. It is yours alone until you share it.',
    );
    expect(diff).toMatchObject({ kind: "dashboard", id: null, beforeLabel: "Nothing yet" });
    expect(diff.after).toContain("type: core/stat");
    expect(diff.after).not.toContain("schemaVersion");

    const answer = (await (
      await tool("ada", "save_my_dashboard")
    ).call(input, {
      proposal: diff,
    } as never)) as { dashboard: { id: string; revision: number; new: boolean }; link: string };
    id = answer.dashboard.id;
    expect(answer.dashboard).toMatchObject({ revision: 1, new: true });
    expect(answer.link).toBe(`/t/${tenant}/workspaces/${dev}/dashboards/${id}`);
    expect((await row(id))?.member_id).toBe(people.ada);
    expect((await audited("dashboard.created", id))?.details).toMatchObject({
      title: "Orders",
      via: "assistant",
      conversationId: CONVERSATION,
    });
  });

  test("a change by `changes`: the card shows the diff; Do it saves over what the card read", async () => {
    const input = { id, changes: [{ set: "widgets.count.title", to: "All orders" }] };
    const { summary, diff } = await describeOf("ada", "save_my_dashboard", input);
    expect(summary).toBe(
      'Save your dashboard "Orders": 2 lines changed. A dashboard of yours keeps no earlier versions.',
    );
    expect(diff.before).toContain("title: Orders");
    expect(diff.after).toContain("title: All orders");
    expect(diff.base).toEqual({ revision: 1, create: false });

    await (await tool("ada", "save_my_dashboard")).call(input, { proposal: diff } as never);
    const saved = await row(id);
    expect(saved?.revision).toBe(2);
    expect(JSON.stringify(saved?.body)).toContain("All orders");
    expect((await audited("dashboard.saved", id))?.details).toMatchObject({ via: "assistant" });

    // The same card again was read at revision 1: someone saved since, so nothing is saved.
    const stale = await refusal(
      (await tool("ada", "save_my_dashboard")).call(input, { proposal: diff } as never),
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.message).toBe(SAVED_SINCE);
  });

  test("what the dashboard schema refuses draws no card", async () => {
    const bad = await refusal(
      describeOf("ada", "save_my_dashboard", {
        id,
        changes: [{ set: "widgets.count.type", to: "core/nothing" }],
      }),
    );
    expect(bad.statusCode).toBe(400);
    const none = await refusal(describeOf("ada", "save_my_dashboard", { body: { widgets: [] } }));
    expect(none.message).toContain("needs a `title`");
  });

  test("another's dashboard is not theirs to change, and one not shared is not found", async () => {
    const theirs = await t.admin.post(`${ws()}/dashboards`, { title: "Admin's" });
    expect(theirs.status).toBe(201);
    const hidden = await refusal(
      describeOf("ada", "save_my_dashboard", { id: theirs.body.id, title: "Mine now" }),
    );
    expect(hidden.statusCode).toBe(404);
  });

  test("Undo in Auto puts a change back, and removes a dashboard it made, while nobody saved since", async () => {
    const input = { id, title: "Orders, renamed" };
    const { diff } = await describeOf("ada", "save_my_dashboard", input);
    const answer = (await (
      await tool("ada", "save_my_dashboard")
    ).call(input, {
      proposal: diff,
    } as never)) as { dashboard: { id: string; revision: number } };
    expect((await row(id))?.title).toBe("Orders, renamed");
    await undoDashboardSave(t.kernel, callerOf("ada"), workspace(), diff, answer.dashboard);
    expect((await row(id))?.title).toBe("Orders");

    const made = await describeOf("ada", "save_my_dashboard", { title: "Scratch" });
    const scratch = (await (
      await tool("ada", "save_my_dashboard")
    ).call({ title: "Scratch" }, { proposal: made.diff } as never)) as {
      dashboard: { id: string; revision: number };
    };
    // Saved again since by the person: Undo would lose that, so it is refused.
    await t.db
      .updateTable("member_dashboard")
      .set({ revision: 2 })
      .where("id", "=", scratch.dashboard.id)
      .execute();
    const later = await refusal(
      undoDashboardSave(t.kernel, callerOf("ada"), workspace(), made.diff, scratch.dashboard),
    );
    expect(later.statusCode).toBe(409);
    await undoDashboardSave(t.kernel, callerOf("ada"), workspace(), made.diff, {
      id: scratch.dashboard.id,
      revision: 2,
    });
    expect(await row(scratch.dashboard.id)).toBeUndefined();
  });

  test("read_my_dashboards lists the person's own, and reads one's body", async () => {
    const read = await tool("ada", "read_my_dashboards");
    const list = (await read.call({})) as { dashboards: { id: string; shownTo: string }[] };
    expect(list.dashboards.map((one) => one.id)).toEqual([id]);
    expect(list.dashboards[0]?.shownTo).toBe("only you");
    const one = (await read.call({ id })) as { body: { widgets: unknown[] } };
    expect(one.body.widgets).toHaveLength(1);
  });
});

describe("sharing and deleting", () => {
  let id: string;
  beforeAll(async () => {
    const input = { title: "Desk", body: { widgets: [stat("count", "Orders")] } };
    const { diff } = await describeOf("ada", "save_my_dashboard", input);
    id = (
      (await (await tool("ada", "save_my_dashboard")).call(input, { proposal: diff } as never)) as {
        dashboard: { id: string };
      }
    ).dashboard.id;
  });

  test("the share card names who will see it; Do it shares it, audited via the assistant", async () => {
    const { summary, diff } = await describeOf("ada", "share_my_dashboard", {
      id,
      with: "groups",
      groups: ["front desk"],
    });
    expect(summary).toBe(
      'Share your dashboard "Desk" with the group Front desk (2 members). They can look and not change it, and each sees only the rows they may read. Now it is shown to only you.',
    );
    expect(diff.audience).toEqual({ now: "only you", after: "the group Front desk (2 members)" });
    await (await tool("ada", "share_my_dashboard")).call({
      id,
      with: "groups",
      groups: ["Front desk"],
    });
    const shares = await t.db
      .selectFrom("dashboard_share")
      .select("group_id")
      .where("dashboard_id", "=", id)
      .execute();
    expect(shares).toEqual([{ group_id: group }]);
    expect((await audited("dashboard.shared_with_groups", id))?.details).toMatchObject({
      via: "assistant",
    });

    const everyone = await describeOf("ada", "share_my_dashboard", { id, with: "everyone" });
    expect(everyone.summary).toContain(
      "with everyone in `dev` who may see dashboards. They can look",
    );
    const same = await refusal(
      describeOf("ada", "share_my_dashboard", { id, with: "groups", groups: ["Front desk"] }),
    );
    expect(same.message).toContain("already shown to the group Front desk");
    const unknown = await refusal(
      describeOf("ada", "share_my_dashboard", { id, with: "groups", groups: ["Vets"] }),
    );
    expect(unknown.message).toBe('This tenant has no group "Vets". Its groups are "Front desk".');
  });

  test("a change to a shared dashboard says they see it at once", async () => {
    const { summary } = await describeOf("ada", "save_my_dashboard", { id, title: "Desk 2" });
    expect(summary).toContain(
      "It is shown to the group Front desk (2 members): they see the change at once.",
    );
  });

  test("unsharing: only you will see it", async () => {
    const { summary } = await describeOf("ada", "share_my_dashboard", { id, with: "only_me" });
    expect(summary).toBe(
      'Stop sharing your dashboard "Desk": only you will see it. Now it is shown to the group Front desk (2 members).',
    );
  });

  test("the delete card says who loses it and that it cannot be undone; Do it deletes it", async () => {
    const { summary } = await describeOf("ada", "delete_my_dashboard", { id });
    expect(summary).toBe(
      `Delete your dashboard "Desk", with 1 widget. It is removed for you, and for the group Front desk (2 members), who see it now. No table and no row is touched. ${DELETE_NO_UNDO}`,
    );
    const answer = await (await tool("ada", "delete_my_dashboard")).call({ id });
    expect(answer).toMatchObject({ deleted: true });
    expect(await row(id)).toBeUndefined();
    expect((await audited("dashboard.deleted", id))?.details).toMatchObject({ via: "assistant" });
  });
});

test("the card's YAML is the body alone, moved left", () => {
  expect(dashboardYaml({ title: "A", widgets: [] })).toBe("title: A\nwidgets: []\n");
  expect(dashboardYaml(null)).toBe("");
});
