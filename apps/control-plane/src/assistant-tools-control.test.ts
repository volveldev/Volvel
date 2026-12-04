import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { controlTools, NO_UNDO, sinceWords } from "./kernel/assistant/control-tools.js";
import {
  type AssistantTool,
  assistantCaller,
  type Caller,
  GATE,
  gateOf,
  offeredTo,
  unlistedWords,
} from "./kernel/assistant/tools.js";
import { mutate } from "./kernel/audit.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden, type HttpError } from "./kernel/errors.js";
import type { RequestContext, WorkspaceRef } from "./kernel/http.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant cancels runs, and pauses or resumes triggers (#377): through the routes' own code,
 * as the person, audited via the assistant. A cancel always asks, Auto too (owner, 2026-12-03);
 * a pause asks like a run, and Auto never does it by itself.
 */

const PASSWORD = "a-good-long-password";
const CONVERSATION = "01a1e7f7-0000-7000-8000-0000000c0377";
let t: TestApp;
let tenant: string;
let dev: string;
const people: Record<string, string> = {};
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const workspace = (): WorkspaceRef => ({ id: dev, tenantId: tenant, slug: "dev" });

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
      done: { type: "set", values: { done: "true" } },
    },
    edges: [
      { from: "start", to: "ask" },
      { from: "ask", to: "done" },
    ],
  },
};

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
  return assistantCaller(own as unknown as RequestContext, {
    conversationId: CONVERSATION,
    actionId: "01a1e7f7-0000-7000-8000-0000000a0377",
  });
};
/** The tools as the person is offered them: less those they can never use here (#390). */
const toolsOf = async (who: string) => {
  const caller = callerOf(who);
  return offeredTo(
    t.kernel,
    caller,
    workspace(),
    await controlTools(t.kernel, caller, workspace()),
  );
};
const tool = async (who: string, name: string): Promise<AssistantTool> => {
  const found = (await toolsOf(who)).find((one) => one.name === name);
  if (!found) throw new Error(`${who} is not offered ${name}`);
  return found;
};
const summary = async (who: string, name: string, input: Record<string, unknown>) =>
  (await (await tool(who, name)).describe?.(input))?.summary ?? "";
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error("It was not refused.");
};
const audited = (action: string, targetId?: string) =>
  t.db
    .selectFrom("audit_entry")
    .select(["details"])
    .where("action", "=", action)
    .where("tenant_id", "=", tenant)
    .$if(targetId !== undefined, (q) => q.where("target_id", "=", targetId as string))
    .orderBy("occurred_at", "desc")
    .executeTakeFirst();

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "ctl", name: "Ctl", addCreator: true })).body.id;
  dev = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;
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
      email: `${name}@ctl.example`,
      name,
      password: PASSWORD,
      bindings: [{ roleId: role }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    people[name] = made.body.id;
  }
  await t.admin.put(
    `${ws()}/drafts/hello/greet`,
    script("export default async () => ({ hi: 1 });\n"),
  );
  await t.admin.put(`${ws()}/drafts/orders/approve`, approving);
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
  test("a cancel waits on a card in both modes, and a pause is never run by Auto by itself", () => {
    expect(GATE.ask_first.cancel).toBe("asks");
    expect(GATE.auto.cancel).toBe("asks");
    const everything = new Set(["anything"]);
    expect(gateOf({ effect: "cancel", resourceId: "anything" }, "auto", everything)).toBe("waits");
    expect(gateOf({ effect: "operate" }, "auto", everything)).toBe("waits");
  });

  test("a run of several models goes by itself in Auto only when each is listed (#497)", () => {
    const runs = [
      { resourceId: "a", path: "reports/a" },
      { resourceId: "b", path: "reports/b" },
    ];
    const tool = { effect: "operate" as const, resourceId: "a", runs };
    expect(gateOf(tool, "auto", new Set(["a", "b"]))).toBe("runs");
    expect(gateOf(tool, "auto", new Set(["a"]))).toBe("waits");
    expect(gateOf(tool, "ask_first", new Set(["a", "b"]))).toBe("waits");
    expect(unlistedWords(tool, "auto", new Set(["a"]))).toBe(
      "Auto asks first: `reports/b` is not listed to run without asking.",
    );
    expect(unlistedWords(tool, "auto", new Set())).toBe(
      "Auto asks first: none of these models is listed to run without asking.",
    );
    expect(unlistedWords(tool, "auto", new Set(["a", "b"]))).toBeUndefined();
    expect(unlistedWords(tool, "ask_first", new Set())).toBeUndefined();
    // A flow or script names no runs: its card is as it was.
    expect(
      unlistedWords({ effect: "operate", resourceId: "a" }, "auto", new Set()),
    ).toBeUndefined();
  });

  test("the tools are offered by permission, each with its effect and a lean schema", async () => {
    const offered = await toolsOf("ada");
    expect(offered.map((one) => [one.name, one.effect])).toEqual([
      ["cancel_run", "cancel"],
      ["cancel_flow_run", "cancel"],
      ["pause_trigger", "operate"],
      ["resume_trigger", "operate"],
    ]);
    for (const one of offered) {
      expect(one.resourceId).toBeUndefined();
      expect(JSON.stringify(one.inputSchema)).not.toMatch(/"title"|"x-/);
    }
    expect(await toolsOf("vic")).toEqual([]);
    expect(await controlTools(t.kernel, callerOf("ada"), undefined)).toEqual([]);
  });

  test("how long ago is said in words", () => {
    const now = Date.parse("2026-12-03T12:00:00Z");
    expect(sinceWords(new Date(now - 1000), now)).toBe("1 second");
    expect(sinceWords(new Date(now - 3 * 60_000), now)).toBe("3 minutes");
    expect(sinceWords(new Date(now - 2 * 3_600_000), now)).toBe("2 hours");
  });
});

describe("canceling", () => {
  test("a queued run: the card says it has not started and cannot be undone; Do it cancels it, audited via the assistant", async () => {
    const started = await t.admin.post(`${ws()}/runs`, { script: "hello/greet", input: {} });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const runId = started.body.id as string;

    const said = await summary("ada", "cancel_run", { runId });
    expect(said).toMatch(new RegExp(`^Cancel the run \`${runId}\` of \`hello/greet\`\\.`));
    expect(said).toContain("It has not started");
    expect(said.endsWith(NO_UNDO)).toBe(true);

    const answer = await (await tool("ada", "cancel_run")).call({ runId });
    expect(answer).toEqual({ runId, script: "hello/greet", status: "cancelled" });
    expect((await t.admin.get(`${ws()}/runs/${runId}`)).body.status).toBe("cancelled");
    const entry = await audited("run.cancelled", runId);
    expect(entry?.details).toMatchObject({
      script: "hello/greet",
      via: "assistant",
      conversationId: CONVERSATION,
    });

    // Once ended, there is nothing to cancel, and no card is drawn.
    const again = await refusal(summary("ada", "cancel_run", { runId }));
    expect(again.statusCode).toBe(409);
    expect(again.message).toContain("nothing to cancel");
    const missing = await refusal(
      summary("ada", "cancel_run", { runId: "01a1e7f7-0000-7000-8000-000000000999" }),
    );
    expect(missing.statusCode).toBe(404);
  });

  test("a flow run held at an approval: the card says so, and Do it cancels it with its steps", async () => {
    const started = await t.admin.post(`${ws()}/flow-runs`, { flow: "orders/approve", input: {} });
    expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
    const flowRunId = started.body.id as string;
    let said = "";
    for (let i = 0; i < 100 && !said.includes("approval"); i += 1) {
      said = await summary("ada", "cancel_flow_run", { flowRunId });
      if (!said.includes("approval")) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(said).toMatch(
      new RegExp(`^Cancel the flow run \`${flowRunId}\` of \`orders/approve\`\\. It started `),
    );
    expect(said).toContain("`ask` waits for an approval");
    expect(said).toContain("The steps in progress are canceled with it.");
    expect(said.endsWith(NO_UNDO)).toBe(true);

    const answer = await (await tool("ada", "cancel_flow_run")).call({ flowRunId });
    expect(answer).toEqual({ flowRunId, flow: "orders/approve", status: "cancelled" });
    expect((await t.admin.get(`${ws()}/flow-runs/${flowRunId}`)).body.status).toBe("cancelled");
    expect((await audited("flow_run.cancelled", flowRunId))?.details).toMatchObject({
      flow: "orders/approve",
      via: "assistant",
    });
    expect((await refusal(summary("ada", "cancel_flow_run", { flowRunId }))).statusCode).toBe(409);
  });

  test("the route answers as it did, through the same code", async () => {
    const started = await t.admin.post(`${ws()}/runs`, { script: "hello/greet", input: {} });
    const cancelled = await t.admin.post(`${ws()}/runs/${started.body.id}/cancel`, {});
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await t.admin.post(`${ws()}/runs/${started.body.id}/cancel`, {})).status).toBe(409);
    const flow = await t.admin.post(`${ws()}/flow-runs`, { flow: "orders/approve", input: {} });
    expect((await t.admin.post(`${ws()}/flow-runs/${flow.body.id}/cancel`, {})).status).toBe(200);
    expect((await audited("run.cancelled", started.body.id))?.details).not.toHaveProperty("via");
  });
});

describe("pausing and resuming a trigger", () => {
  const isPaused = async () =>
    (await t.admin.get(`${ws()}/triggers`)).body.items.find(
      (one: { path: string }) => one.path === "nightly/greet",
    ).paused;

  test("a pause and a resume each wait on a card that says what they do, and are audited via the assistant", async () => {
    const pause = await summary("ada", "pause_trigger", {
      path: "nightly/greet",
      reason: "Quiet week",
    });
    expect(pause).toBe(
      'Pause the schedule `nightly/greet`, which starts `hello/greet`. Nothing it would start is started until it is resumed. A time that comes due while it is paused fires once when it is resumed. Why, shown to everyone here: "Quiet week".',
    );
    expect(
      await (await tool("ada", "pause_trigger")).call({
        path: "nightly/greet",
        reason: "Quiet week",
      }),
    ).toEqual({ trigger: "nightly/greet", paused: true });
    expect(await isPaused()).toMatchObject({ reason: "Quiet week", by: people.ada });
    expect((await audited("trigger.paused"))?.details).toMatchObject({
      path: "nightly/greet",
      reason: "Quiet week",
      via: "assistant",
      conversationId: CONVERSATION,
    });
    const twice = await refusal(summary("ada", "pause_trigger", { path: "nightly/greet" }));
    expect(twice.statusCode).toBe(409);
    expect(twice.message).toMatch(/^The schedule `nightly\/greet` is already paused/);

    expect(await summary("ada", "resume_trigger", { path: "nightly/greet" })).toMatch(
      /^Resume the schedule `nightly\/greet`, which starts `hello\/greet`, paused \d+ seconds? ago\. A time that came due while it was paused fires once now\.$/,
    );
    expect(await (await tool("ada", "resume_trigger")).call({ path: "nightly/greet" })).toEqual({
      trigger: "nightly/greet",
      paused: false,
    });
    expect(await isPaused()).toBeNull();
    expect((await audited("trigger.resumed"))?.details).toMatchObject({ via: "assistant" });
    expect(
      (await refusal(summary("ada", "resume_trigger", { path: "nightly/greet" }))).statusCode,
    ).toBe(409);
  });

  test("a trigger that is not deployed is not found, in words", async () => {
    const missing = await refusal(summary("ada", "pause_trigger", { path: "nightly/nothing" }));
    expect(missing.statusCode).toBe(404);
    expect(missing.message).toBe("There is no trigger `nightly/nothing` deployed in `dev`.");
  });

  test("a pause held by the workspace's own pause says the resume leaves it held", async () => {
    await (await tool("ada", "pause_trigger")).call({ path: "nightly/greet" });
    await t.db
      .updateTable("workspace")
      .set({ triggers_paused: true })
      .where("id", "=", dev)
      .execute();
    try {
      expect(await summary("ada", "resume_trigger", { path: "nightly/greet" })).toContain(
        "The workspace's pause stays",
      );
      await (await tool("ada", "resume_trigger")).call({ path: "nightly/greet" });
      expect(await summary("ada", "pause_trigger", { path: "nightly/greet" })).toContain(
        "The workspace's triggers are paused already: this pause still holds it once they are resumed.",
      );
      await (await tool("ada", "pause_trigger")).call({ path: "nightly/greet" });
      expect(await (await tool("ada", "resume_trigger")).call({ path: "nightly/greet" })).toEqual({
        trigger: "nightly/greet",
        paused: false,
        stillHeldBy: "workspace",
      });
    } finally {
      await t.db
        .updateTable("workspace")
        .set({ triggers_paused: false })
        .where("id", "=", dev)
        .execute();
    }
  });
});
