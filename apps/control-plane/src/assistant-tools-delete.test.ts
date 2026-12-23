import { namesPath } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  BRING_BACK,
  deleteTools,
  KEPT_IN_HISTORY,
  makeDeleteTools,
  namersWords,
  UNTIL_DEPLOYED,
} from "./kernel/assistant/delete-tools.js";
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
 * The assistant proposes deleting a resource and discarding a draft (#381): a delete is a draft
 * that removes the resource, for a person to deploy; both always ask, Auto too, and only in a
 * development workspace (owner, 2026-12-03). The card names what uses it and how to bring it back.
 */

const PASSWORD = "a-good-long-password";
const CONVERSATION = "01a1e7f7-0000-7000-8000-0000000c0381";
let t: TestApp;
let tenant: string;
let dev: string;
let prod: string;
const people: Record<string, string> = {};
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const workspace = (): WorkspaceRef => ({ id: dev, tenantId: tenant, slug: "dev" });
const production = (): WorkspaceRef => ({ id: prod, tenantId: tenant, slug: "prod" });

const script = (code: string) => ({
  kind: "script",
  schemaVersion: 1,
  body: {
    description: "",
    input: { type: "object" },
    output: { type: "object" },
    timeoutSeconds: 60,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [] },
    source: { language: "typescript", code },
  },
});
const calling = (path: string) => ({
  kind: "flow",
  schemaVersion: 1,
  body: {
    nodes: {
      start: { type: "trigger", trigger: { type: "manual" } },
      greet: { type: "script", script: path },
    },
    edges: [{ from: "start", to: "greet" }],
  },
});

const callerOf = (who: string): Caller => {
  const principal = { type: "member" as const, id: people[who] as string };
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
    actionId: "01a1e7f7-0000-7000-8000-0000000a0381",
  });
};
/** The tools as the person is offered them: less those they can never use there (#390). */
const toolsOf = async (who: string, where = workspace()) => {
  const caller = callerOf(who);
  return offeredTo(t.kernel, caller, where, await deleteTools(t.kernel, caller, where));
};
const tool = async (who: string, name: string): Promise<AssistantTool> => {
  const found = (await toolsOf(who)).find((one) => one.name === name);
  if (!found) throw new Error(`${who} is not offered ${name}`);
  return found;
};
const card = async (name: string, input: Record<string, unknown>) =>
  (await (await tool("ada", name)).describe?.(input)) ?? { summary: "" };
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error("It was not refused.");
};
const draftAt = (path: string) =>
  t.db
    .selectFrom("resource_draft")
    .select(["deleted", "revision"])
    .where("workspace_id", "=", dev)
    .where("path", "=", path)
    .executeTakeFirst();
const audited = (action: string, targetId: string) =>
  t.db
    .selectFrom("audit_entry")
    .select(["details"])
    .where("action", "=", action)
    .where("tenant_id", "=", tenant)
    .where("target_id", "=", targetId)
    .orderBy("occurred_at", "desc")
    .executeTakeFirst();

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "del", name: "Del", addCreator: true })).body.id;
  for (const type of ["dev", "production"] as const) {
    const made = await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: type === "dev" ? "dev" : "prod",
      name: type,
      type,
      triggersPaused: true,
    });
    if (type === "dev") dev = made.body.id;
    else prod = made.body.id;
  }
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  for (const [name, role] of [
    ["ada", roles.tenant_admin],
    ["vic", roles.viewer],
  ] as const) {
    const made = await t.admin.post(`/tenants/${tenant}/members`, {
      email: `${name}@del.example`,
      name,
      password: PASSWORD,
      bindings: [{ roleId: role }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    people[name] = made.body.id;
  }
  const code = "export default async () => ({ hi: 1 });\n";
  await t.admin.put(`${ws()}/drafts/hello/greet`, script(code));
  await t.admin.put(`${ws()}/drafts/hello/alone`, script(code));
  await t.admin.put(`${ws()}/drafts/hello/kept`, script(code));
  await t.admin.put(`${ws()}/drafts/orders/run`, calling("hello/greet"));
  await t.admin.put(`${ws()}/drafts/nightly/greet`, {
    kind: "schedule",
    schemaVersion: 1,
    body: { cron: "0 3 * * *", timezone: "UTC", script: "hello/greet", input: {} },
  });
  const deployed = await t.admin.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
});
afterAll(async () => {
  await t?.stop();
});

describe("the gate", () => {
  test("a remove waits on a card in both modes, Auto too", () => {
    expect(GATE.ask_first.remove).toBe("asks");
    expect(GATE.auto.remove).toBe("asks");
    expect(gateOf({ effect: "remove", resourceId: "x" }, "auto", new Set(["x"]))).toBe("waits");
  });

  test("offered in a dev workspace to someone who writes resources; not in production, nor to a viewer", async () => {
    const offered = await toolsOf("ada");
    expect(offered.map((one) => [one.name, one.effect, one.permission])).toEqual([
      ["delete_resource", "remove", "resource:write"],
      ["discard_draft", "remove", "resource:write"],
    ]);
    for (const one of offered) expect(JSON.stringify(one.inputSchema)).not.toMatch(/"title"|"x-/);
    expect(await toolsOf("vic")).toEqual([]);
    expect(await toolsOf("ada", production())).toEqual([]);
    expect(await deleteTools(t.kernel, callerOf("ada"), undefined)).toEqual([]);
  });

  test("called in production all the same, each is refused in the production words", async () => {
    for (const one of makeDeleteTools(t.kernel, callerOf("ada"), production())) {
      const input =
        one.name === "delete_resource" ? { kind: "script", path: "a/b" } : { path: "a/b" };
      expect((await refusal(Promise.resolve(one.describe?.(input)))).problemCode).toBe(
        "production_workspace",
      );
    }
  });

  test("connections, data sources, roles and bindings are not kinds it deletes", async () => {
    const kinds = (
      (await tool("ada", "delete_resource")).inputSchema.properties as {
        kind: { enum: string[] };
      }
    ).kind.enum;
    for (const kind of ["connection", "connection_group", "data_source", "role", "binding"]) {
      expect(kinds).not.toContain(kind);
    }
  });
});

describe("what names a resource", () => {
  test("by the fields a reference is written in, never by text", () => {
    expect(namesPath({ nodes: { a: { type: "script", script: "x/y" } } }, "x/y")).toBe(true);
    expect(namesPath({ uses: { tables: ["orders"] } }, "orders")).toBe(true);
    expect(
      namesPath({ widgets: [{ data: { value: { source: { query: "q/one" } } } }] }, "q/one"),
    ).toBe(true);
    expect(namesPath({ description: "x/y" }, "x/y")).toBe(false);
    expect(namesPath({ widgets: [{ type: "w/chart" }] }, "w/chart")).toBe(false);
    expect(namesPath({ widgets: [{ type: "w/chart" }] }, "w/chart", { widget: true })).toBe(true);
  });

  test("said kind by kind", () => {
    expect(
      namersWords([
        { kind: "flow", path: "b" },
        { kind: "flow", path: "a" },
        { kind: "query", path: "q" },
      ]),
    ).toBe("the flows `a` and `b`, and the saved query `q`");
  });
});

describe("deleting", () => {
  test("the card names what uses it and how to bring it back; Do it saves a draft that removes it, audited via the assistant", async () => {
    const { summary, diff } = await card("delete_resource", {
      kind: "script",
      path: "hello/greet",
    });
    expect(summary).toMatch(/^Delete the script `hello\/greet`: save a draft that removes it\./);
    expect(summary).toContain(UNTIL_DEPLOYED);
    expect(summary).toContain(
      "The flow `orders/run`, and the schedule `nightly/greet` name it: change them before it is deployed.",
    );
    expect(summary.endsWith(BRING_BACK)).toBe(true);

    const answer = (await (
      await tool("ada", "delete_resource")
    ).call({ kind: "script", path: "hello/greet" }, { proposal: diff })) as Record<string, unknown>;
    expect(answer).toMatchObject({
      deletes: { kind: "script", path: "hello/greet" },
      deployed: false,
      deploy: { possible: false },
    });
    expect(await draftAt("hello/greet")).toMatchObject({ deleted: true });
    // Still deployed: only a person's deploy removes it.
    expect((await t.admin.get(`${ws()}/resources/hello/greet`)).status).toBe(200);
    expect((await audited("resource.draft_saved", "hello/greet"))?.details).toMatchObject({
      deleted: true,
      via: "assistant",
      conversationId: CONVERSATION,
    });

    const again = await refusal(card("delete_resource", { kind: "script", path: "hello/greet" }));
    expect(again.message).toContain("A draft already deletes the script `hello/greet`");
  });

  test("nothing names it: the card says so", async () => {
    const { summary } = await card("delete_resource", { kind: "script", path: "hello/alone" });
    expect(summary).toContain("Nothing else in the workspace names it.");
  });

  test("a draft over it is replaced and kept; one saved since the card is refused with the editor's words", async () => {
    await t.admin.put(`${ws()}/drafts/hello/kept`, script("export default async () => ({});\n"));
    const now = await draftAt("hello/kept");
    const { summary, diff } = await card("delete_resource", { kind: "script", path: "hello/kept" });
    expect(summary).toContain(
      `Its draft, revision ${now?.revision}, is replaced, and kept in its earlier versions.`,
    );
    await t.admin.put(`${ws()}/drafts/hello/kept`, {
      ...script("export default async () => ({ two: 2 });\n"),
      revision: now?.revision,
    });
    const refused = await refusal(
      (await tool("ada", "delete_resource")).call(
        { kind: "script", path: "hello/kept" },
        { proposal: diff },
      ),
    );
    expect(refused.problemCode).toBe("draft_changed");
    expect(await draftAt("hello/kept")).toMatchObject({
      deleted: false,
      revision: Number(now?.revision) + 1,
    });
  });

  test("what is not there, is of another kind, is only a draft, or is kept in the repository is refused in words", async () => {
    expect(
      (await refusal(card("delete_resource", { kind: "script", path: "no/such" }))).message,
    ).toContain("A script `no/such` deployed in `dev`");
    expect(
      (await refusal(card("delete_resource", { kind: "flow", path: "hello/alone" }))).statusCode,
    ).toBe(404);

    await t.admin.put(`${ws()}/drafts/hello/new`, script("export default async () => ({});\n"));
    expect(
      (await refusal(card("delete_resource", { kind: "script", path: "hello/new" }))).message,
    ).toContain("was never deployed: it is only a draft. Delete the draft instead.");

    // A rename draft (#780): at its new path it is only a draft, and at its old path the rename
    // draft is deleted first.
    const renamed = await t.admin.put(`${ws()}/drafts/hello/alone`, {
      ...script("export default async () => ({ hi: 1 });\n"),
      path: "hello/lonely",
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    try {
      expect(
        (await refusal(card("delete_resource", { kind: "script", path: "hello/lonely" }))).message,
      ).toBe(
        "The script `hello/lonely` is only a draft: it renames `hello/alone`. Delete the draft, and `hello/alone` stays as it is deployed.",
      );
      expect(
        (await refusal(card("delete_resource", { kind: "script", path: "hello/alone" }))).message,
      ).toBe(
        "A draft renames the script `hello/alone` to `hello/lonely`. Delete that draft first, then delete `hello/alone`.",
      );
    } finally {
      expect((await t.admin.delete(`${ws()}/drafts/hello/lonely`)).status).toBeLessThan(300);
    }

    await t.db
      .updateTable("resource")
      .set({ ownership: "code" })
      .where("workspace_id", "=", dev)
      .where("key", "=", "hello/alone")
      .execute();
    try {
      expect(
        (await refusal(card("delete_resource", { kind: "script", path: "hello/alone" }))).message,
      ).toContain("is kept in the repository, and is removed there, unless a person takes it over");
    } finally {
      await t.db
        .updateTable("resource")
        .set({ ownership: "ui" })
        .where("workspace_id", "=", dev)
        .where("key", "=", "hello/alone")
        .execute();
    }
  });
});

describe("discarding", () => {
  test("a draft that deletes: the card says it stays; Do it discards it, audited via the assistant", async () => {
    const { summary, diff } = await card("discard_draft", { path: "hello/greet" });
    expect(summary).toBe(
      `Delete the draft that removes the script \`hello/greet\`: it stays as it is deployed. ${KEPT_IN_HISTORY}`,
    );
    const answer = await (await tool("ada", "discard_draft")).call(
      { path: "hello/greet" },
      { proposal: diff },
    );
    expect(answer).toMatchObject({ discarded: { path: "hello/greet" }, stillDeployed: true });
    expect(await draftAt("hello/greet")).toBeUndefined();
    expect((await audited("resource.draft_discarded", "hello/greet"))?.details).toMatchObject({
      via: "assistant",
    });
  });

  test("a draft never deployed: the card says it goes, and what names it", async () => {
    await t.admin.put(`${ws()}/drafts/orders/new`, calling("hello/new"));
    const { summary, diff } = await card("discard_draft", { path: "hello/new" });
    expect(summary).toContain(
      "Delete the draft of the script `hello/new`, which was never deployed: it is no longer in the workspace. The flow `orders/new` names it.",
    );
    await (await tool("ada", "discard_draft")).call({ path: "hello/new" }, { proposal: diff });
    expect(await draftAt("hello/new")).toBeUndefined();
  });

  test("a draft saved since the card is refused, and kept", async () => {
    const revision = Number((await draftAt("hello/kept"))?.revision);
    const { summary, diff } = await card("discard_draft", { path: "hello/kept" });
    expect(summary).toContain(`revision ${revision}: it goes back to how it was last deployed.`);
    await t.admin.put(`${ws()}/drafts/hello/kept`, {
      ...script("export default async () => ({ three: 3 });\n"),
      revision,
    });
    const refused = await refusal(
      (await tool("ada", "discard_draft")).call({ path: "hello/kept" }, { proposal: diff }),
    );
    expect(refused.problemCode).toBe("draft_changed");
    expect(await draftAt("hello/kept")).toMatchObject({ revision: revision + 1 });
    expect((await refusal(card("discard_draft", { path: "no/draft" }))).statusCode).toBe(404);
  });
});

describe("at the same time as a deploy", () => {
  test("a discard waits behind a deploy holding the workspace, and neither deadlocks (#381)", async () => {
    await t.admin.put(`${ws()}/drafts/hello/alone`, script("export default async () => ({});\n"));
    const { diff } = await card("discard_draft", { path: "hello/alone" });
    const discard = await tool("ada", "discard_draft");
    let discarding: Promise<unknown> | undefined;
    // As a deploy does: the workspace first, then the drafts it settles. A discard that locked the
    // draft before holding the workspace deadlocked with it (Postgres 40P01).
    await t.db.transaction().execute(async (trx) => {
      await trx.selectFrom("workspace").select("id").where("id", "=", dev).forUpdate().execute();
      discarding = discard
        .call({ path: "hello/alone" }, { proposal: diff })
        .catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await trx
        .selectFrom("resource_draft")
        .select("revision")
        .where("workspace_id", "=", dev)
        .where("path", "=", "hello/alone")
        .forUpdate()
        .execute();
      // Longer than Postgres's deadlock_timeout (1s), so a deadlock would have been found.
      await new Promise((resolve) => setTimeout(resolve, 1500));
    });
    expect(await discarding).toMatchObject({ discarded: { path: "hello/alone" } });
    expect(await draftAt("hello/alone")).toBeUndefined();
  });
});
