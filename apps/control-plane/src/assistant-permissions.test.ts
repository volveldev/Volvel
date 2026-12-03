import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { canI } from "./kernel/assistant/can-i.js";
import { answer, permissionsText, standingIn } from "./kernel/assistant/may.js";
import { systemText } from "./kernel/assistant/system.js";
import {
  type AssistantTool,
  assistantCaller,
  assistantTools,
  type Caller,
} from "./kernel/assistant/tools.js";
import { mutate } from "./kernel/audit.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden } from "./kernel/errors.js";
import type { RequestContext, WorkspaceRef } from "./kernel/http.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant knows what the person may do before it tries (#390): a short summary of it in the
 * instructions, no tool the person can never use, and `describe` and `can_i` for one path. Each
 * is read from the person's roles as `authorize.ts` reads them, and grants nothing.
 */

const PASSWORD = "a-good-long-password";
const CONVERSATION = "01a1e7f7-0000-7000-8000-0000000c0390";
/** About 150 tokens, at about four characters each. */
const SUMMARY_MAX = 600;

let t: TestApp;
let tenant: string;
let dev: string;
let prod: string;
const people: Record<string, string> = {};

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
const approving = {
  kind: "flow",
  schemaVersion: 1,
  body: {
    nodes: {
      start: { type: "trigger", trigger: { type: "manual" } },
      ask: { type: "approval", title: "Go ahead?" },
    },
    edges: [{ from: "start", to: "ask" }],
  },
};

const place = (id: string, slug: string): WorkspaceRef => ({ id, tenantId: tenant, slug });
const devWs = () => place(dev, "dev");
const prodWs = () => place(prod, "prod");

/** The person as the assistant calls the tools: their checks, and writes marked as its own. */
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
  return assistantCaller(own as unknown as RequestContext, { conversationId: CONVERSATION });
};
const chat = { conversationId: CONVERSATION, tenantId: "" };
const toolsOf = async (who: string, workspace = devWs()) =>
  assistantTools(t.kernel, callerOf(who), workspace, { ...chat, tenantId: tenant });
const namesOf = async (who: string, workspace = devWs()) =>
  (await toolsOf(who, workspace)).map((one) => one.name);
const summaryOf = async (who: string, workspace = devWs()) =>
  permissionsText(await standingIn(t.kernel, callerOf(who), workspace));
const tool = async (who: string, name: string, workspace = devWs()): Promise<AssistantTool> => {
  const found = (await toolsOf(who, workspace)).find((one) => one.name === name);
  if (!found) throw new Error(`${who} is not offered ${name}`);
  return found;
};

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "may", name: "May", addCreator: true })).body.id;
  dev = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  prod = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "prod",
      name: "Prod",
      type: "production",
    })
  ).body.id;
  const ws = `/tenants/${tenant}/workspaces/${dev}`;
  await t.admin.put(
    `${ws}/drafts/hello/greet`,
    script("export default async () => ({ hi: 1 });\n"),
  );
  await t.admin.put(`${ws}/drafts/maths/sum`, script("export default async () => ({ n: 2 });\n"));
  await t.admin.put(`${ws}/drafts/orders/approve`, approving);
  const deployed = await t.admin.post(`${ws}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);

  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  const role = async (name: string, permissions: string[]) => {
    const made = await t.admin.post(`/tenants/${tenant}/roles`, { name, permissions });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  const builder = await role("builder", [
    "*:read",
    "resource:write",
    "code:write",
    "run:write",
    "flow_run:write",
  ]);
  const author = await role("author", ["*:read", "resource:write"]);
  const runsOne = await role("runs_one", ["resource:read", "run:write"]);
  const greet = await t.db
    .selectFrom("resource")
    .select("id")
    .where("workspace_id", "=", dev)
    .where("path", "=", "hello/greet")
    .executeTakeFirstOrThrow();
  for (const [name, binding] of [
    ["ada", { roleId: roles.tenant_admin }],
    // Devi builds and runs, and may not decide approvals.
    ["devi", { roleId: builder, workspaceId: dev }],
    // Dan drafts flows and tables, and may not write code.
    ["dan", { roleId: author, workspaceId: dev }],
    // Pat may read and run one script, and nothing else.
    ["pat", { roleId: runsOne, workspaceId: dev, resourceId: greet.id }],
  ] as const) {
    const made = await t.admin.post(`/tenants/${tenant}/members`, {
      email: `${name}@may.example`,
      name,
      password: PASSWORD,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    people[name] = made.body.id;
    const bound = await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      ...binding,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
});
afterAll(async () => {
  await t?.stop();
});

describe("the summary in the instructions", () => {
  test("a tenant admin may do everything here, said in one short line", async () => {
    const text = await summaryOf("ada");
    expect(text).toContain(
      "Yes: read; draft flows, tables, schedules and triggers; draft scripts;",
    );
    expect(text).toContain("decide approvals");
    expect(text).not.toContain("No,");
  });

  test("Devi may not decide approvals, and is told why", async () => {
    expect(await summaryOf("devi")).toContain("decide approvals");
    expect(await summaryOf("devi")).toMatch(
      /No, for want of: [^\n]*`approval:write` \(decide approvals\)/,
    );
  });

  test("someone without code:write may not draft scripts, and is told why", async () => {
    expect(await summaryOf("dan")).toMatch(/No, for want of: [^\n]*`code:write` \(draft scripts\)/);
  });

  test("a production workspace takes no drafts, and says so once for every kind", async () => {
    const text = await summaryOf("ada", prodWs());
    expect(text).toMatch(
      /No, as this is a production workspace[^:]*: draft flows, tables, schedules and triggers; draft scripts; draft pages and docs; delete\./,
    );
    expect(text).toContain("run scripts");
  });

  test("a grant on one path names the path", async () => {
    const text = await summaryOf("pat");
    expect(text).toContain("Only some paths: read (`hello/greet`); run scripts (`hello/greet`)");
    expect(text).toMatch(/No, for want of: [^\n]*`flow_run:write` \(start flows\)/);
  });

  test("the tenant's switch for console code is a reason of its own", async () => {
    const off = await t.admin.patch(`/tenants/${tenant}`, { consoleCode: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    try {
      expect(await summaryOf("devi")).toMatch(
        /No, as the tenant turned off code written in the console: draft scripts\./,
      );
      expect(await namesOf("devi")).not.toContain("draft_script");
    } finally {
      await t.admin.patch(`/tenants/${tenant}`, { consoleCode: true });
    }
  });

  test("it stays under about 150 tokens for everyone, and goes at the end of the instructions", async () => {
    for (const who of ["ada", "devi", "dan", "pat"]) {
      for (const workspace of [devWs(), prodWs()]) {
        const text = await summaryOf(who, workspace);
        expect(text.length, `${who} in ${workspace.slug}: ${text}`).toBeLessThanOrEqual(
          SUMMARY_MAX,
        );
      }
    }
    const summary = await summaryOf("devi");
    const system = systemText({
      person: { name: "Devi", email: "devi@may.example" },
      tenant: { name: "May", slug: "may" },
      workspace: { name: "Dev", slug: "dev" },
      permissions: summary,
    });
    expect(system.endsWith(summary)).toBe(true);
    expect(system).toContain("a tenant admin grants permissions");
    // The same bytes each time it is read, so the provider's cache holds.
    expect(await summaryOf("devi")).toBe(summary);
  });
});

describe("the tools offered", () => {
  test("Devi is not offered decide_approval; Dan not draft_script; production not the drafts", async () => {
    expect(await namesOf("ada")).toEqual(
      expect.arrayContaining(["decide_approval", "draft_flow", "draft_script", "can_i"]),
    );
    expect(await namesOf("devi")).not.toContain("decide_approval");
    expect(await namesOf("devi")).toContain("draft_script");
    const dan = await namesOf("dan");
    expect(dan).toContain("draft_flow");
    expect(dan).not.toContain("draft_script");
    const inProduction = await namesOf("ada", prodWs());
    for (const name of ["draft_flow", "draft_script", "draft_table"]) {
      expect(inProduction).not.toContain(name);
    }
  });

  test("a grant on one script offers what that script needs, and nothing it can never use", async () => {
    const names = await namesOf("pat");
    expect(names).toEqual(expect.arrayContaining(["run", "describe", "cancel_run", "can_i"]));
    for (const name of ["start", "cancel_flow_run", "pause_trigger", "draft_flow"]) {
      expect(names).not.toContain(name);
    }
  });

  test("no one is offered a tool whose needs they hold nowhere here", async () => {
    for (const who of ["ada", "devi", "dan", "pat"]) {
      for (const workspace of [devWs(), prodWs()]) {
        const standing = await standingIn(t.kernel, callerOf(who), workspace);
        for (const one of await toolsOf(who, workspace)) {
          if (!one.needs) continue;
          expect((await answer(standing, one.needs)).may, `${who}: ${one.name}`).not.toBe("no");
        }
      }
    }
  });
});

describe("one path", () => {
  const ask = async (who: string, action: string, path: string, workspace = devWs()) =>
    (await tool(who, "can_i", workspace)).call({ action, path });

  test("can_i answers run, start, draft and delete without trying", async () => {
    expect(await ask("pat", "run", "hello/greet")).toEqual({
      action: "run",
      path: "hello/greet",
      may: true,
    });
    // What Pat may neither read nor run is not said to be there.
    expect(await ask("pat", "run", "maths/sum")).toMatchObject({
      may: false,
      why: "it needs `run:write`",
    });
    expect(await ask("pat", "draft", "hello/greet")).toMatchObject({
      may: false,
      why: "it needs `resource:write`",
    });
    expect(await ask("devi", "start", "hello/greet")).toMatchObject({
      may: false,
      why: "it is a script, not a flow",
    });
    expect(await ask("dan", "draft", "hello/greet")).toMatchObject({
      may: false,
      why: "it needs `code:write`",
    });
    expect(await ask("dan", "draft", "inventory/new-flow")).toMatchObject({ may: true });
    expect(await ask("dan", "delete", "inventory/new-flow")).toMatchObject({
      may: false,
      why: "there is nothing at that path",
    });
    expect(await ask("ada", "draft", "hello/greet", prodWs())).toMatchObject({
      may: false,
      why: expect.stringContaining("production workspace"),
    });
    expect(await canI(t.kernel, callerOf("ada"), devWs(), "delete", "orders/approve")).toEqual({
      may: "yes",
    });
  });

  test("describe says whether the person may run, draft or delete the path", async () => {
    const of = async (who: string, path: string) => (await tool(who, "describe")).call({ path });
    expect(await of("devi", "hello/greet")).toMatchObject({ may: ["run", "draft", "delete"] });
    expect(await of("dan", "hello/greet")).toMatchObject({
      may: [],
      mayNot: {
        run: "it needs `run:write`",
        draft: "it needs `code:write`",
        delete: "it needs `code:write`",
      },
    });
    expect(await of("pat", "hello/greet")).toMatchObject({
      may: ["run"],
      mayNot: { draft: "it needs `resource:write`" },
    });
  });
});
