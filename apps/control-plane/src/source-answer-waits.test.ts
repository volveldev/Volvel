import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { completeRun, passOnAnswers } from "./kernel/execution/runs.js";
import { fireDueSchedules } from "./kernel/execution/triggers.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, place, script } from "./testing-flows.js";

/**
 * What a trigger source gave is not lost when it cannot be passed on as its run ends (#1040): the
 * sender of a webhook was told 202, and nothing else remembers the delivery.
 */
let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

/** Makes the first read of the trigger fail while `during` runs, as a lost connection does. */
async function withoutTriggers(during: () => Promise<unknown>) {
  const db = t.kernel.db;
  const selectFrom = db.selectFrom.bind(db);
  let failed = 0;
  // biome-ignore lint/suspicious/noExplicitAny: a stand-in for a lost connection
  (db as any).selectFrom = (table: any) => {
    if (table === "trigger_state" && failed === 0) {
      failed += 1;
      throw new Error("Connection terminated unexpectedly");
    }
    return selectFrom(table);
  };
  try {
    await during();
  } finally {
    // biome-ignore lint/suspicious/noExplicitAny: as above
    (db as any).selectFrom = selectFrom;
  }
  expect(failed).toBe(1);
}

/** Makes the start of a run fail while `during` runs, with the transaction it is in. */
async function withoutQueue(during: () => Promise<unknown>) {
  const enqueue = t.kernel.queue.enqueue;
  t.kernel.queue.enqueue = async () => {
    throw new Error("Connection terminated unexpectedly");
  };
  try {
    await during();
  } finally {
    t.kernel.queue.enqueue = enqueue;
  }
}

const heard = (event: string) =>
  manifest("trigger", `on-${event}`, {
    type: "event",
    event: `platform/run-${event}`,
    script: "heard",
    filter: 'event.payload.script == "checks"',
  });

/** A flow with two starts that each have a source: a webhook, and a schedule. */
const sourced = (hook: string, tick: string, keys = false) =>
  manifest("flow", "orders", {
    nodes: {
      [hook]: {
        type: "trigger",
        trigger: { type: "webhook", source: "checks" },
        ...(keys ? { key: "hook" } : {}),
      },
      [tick]: {
        type: "trigger",
        trigger: { type: "schedule", cron: "* * * * *", source: "inbox" },
        ...(keys ? { key: "tick" } : {}),
      },
      done: { type: "set", values: { ok: "true" } },
    },
    edges: [
      { from: hook, to: "done" },
      { from: tick, to: "done" },
    ],
  });

describe("a start step renamed while its source runs, with its old name as its key (#1161)", () => {
  const others = [
    script("work"),
    manifest("trigger_source", "checks", { entry: "work", mode: "webhook" }),
    manifest("trigger_source", "inbox", { entry: "work", mode: "poll" }),
  ];
  const started = (workspace: string) =>
    t.db
      .selectFrom("flow_run")
      .select(["trigger_node", "input"])
      .where("workspace_id", "=", workspace)
      .execute();

  test("a webhook's delivery still starts the flow, from the step's new name", async () => {
    const p = await place(t, [...others, sourced("hook", "tick")]);
    const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[];
    const url = listed.find((one) => one.url)?.url as string;
    const sent = await t.app.inject({
      method: "POST",
      url: new URL(url).pathname,
      headers: { "content-type": "application/json" },
      payload: { a: 1 },
    });
    expect(sent.statusCode).toBe(202);
    const source = await p.claim();
    await p.deploy([...others, sourced("arrived", "tock", true)]);
    await completeRun(t.kernel, p.scope, source.id, 1, { input: { a: 1 } });
    expect(await started(p.workspace)).toEqual([{ trigger_node: "arrived", input: { a: 1 } }]);
    await t.db.updateTable("trigger_state").set({ enabled: false }).execute();
  });

  test("a schedule's items start the flow, and its cursor moves on", async () => {
    const p = await place(t, [...others, sourced("hook", "tick")]);
    await fireDueSchedules(t.kernel, new Date(later(120)));
    const source = await p.claim();
    await p.deploy([...others, sourced("arrived", "tock", true)]);
    await completeRun(t.kernel, p.scope, source.id, 1, { items: [{ n: 1 }], cursor: 7 });
    expect(await started(p.workspace)).toEqual([{ trigger_node: "tock", input: { n: 1 } }]);
    const row = await t.db
      .selectFrom("trigger_state")
      .select("cursor")
      .where("workspace_id", "=", p.workspace)
      .where("node_id", "=", "tock")
      .executeTakeFirstOrThrow();
    expect(row.cursor).toBe(7);
    await t.db.updateTable("trigger_state").set({ enabled: false }).execute();
  });

  test("two starts that take each other's names each get their own source's answer", async () => {
    const two = (first: string, second: string) => {
      const step = (key: string) => ({
        type: "trigger",
        trigger: { type: "webhook", source: "checks" },
        key,
      });
      return manifest("flow", "orders", {
        nodes: {
          [first]: step("one"),
          [second]: step("two"),
          done: { type: "set", values: { ok: "true" } },
        },
        edges: [
          { from: first, to: "done" },
          { from: second, to: "done" },
        ],
      });
    };
    const p = await place(t, [...others, two("a", "b")]);
    const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as {
      url?: string;
      node?: string;
    }[];
    const url = listed.find((one) => one.node === "a")?.url as string;
    await t.app.inject({
      method: "POST",
      url: new URL(url).pathname,
      headers: { "content-type": "application/json" },
      payload: {},
    });
    const source = await p.claim();
    await p.deploy([...others, two("b", "a")]);
    await completeRun(t.kernel, p.scope, source.id, 1, { input: { a: 1 } });
    expect(await started(p.workspace)).toEqual([{ trigger_node: "b", input: { a: 1 } }]);
  });

  test.each([
    ["another key", { key: "two" }],
    ["no key", {}],
  ])(
    "a start that takes the name of a removed one, with %s, does not get its answer",
    async (_what, now) => {
      const one = (more: object) =>
        manifest("flow", "orders", {
          nodes: {
            hook: { type: "trigger", trigger: { type: "webhook", source: "checks" }, ...more },
            done: { type: "set", values: { ok: "true" } },
          },
          edges: [{ from: "hook", to: "done" }],
        });
      const p = await place(t, [...others, one({ key: "one" })]);
      const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[];
      await t.app.inject({
        method: "POST",
        url: new URL(listed.find((found) => found.url)?.url as string).pathname,
        headers: { "content-type": "application/json" },
        payload: {},
      });
      const source = await p.claim();
      await p.deploy([...others, one(now)]);
      await completeRun(t.kernel, p.scope, source.id, 1, { input: { a: 1 } });
      expect(await started(p.workspace)).toEqual([]);
      expect((await p.run(source.id)).output).toMatchObject({
        refused: [{ index: 0, reason: expect.stringContaining("removed or turned off") }],
      });
    },
  );
});

/** A webhook with a source, whose run was claimed and whose answer could not be passed on. */
async function delivered(failing = withoutTriggers) {
  const p = await place(t, [
    script("work"),
    script("heard"),
    manifest("trigger_source", "checks", { entry: "work", mode: "webhook" }),
    manifest("trigger", "hook", { type: "webhook", script: "work", source: "checks" }),
    heard("succeeded"),
    heard("failed"),
  ]);
  const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[];
  const url = listed.find((one) => one.url)?.url as string;
  const sent = await t.app.inject({
    method: "POST",
    url: new URL(url).pathname,
    headers: { "content-type": "application/json" },
    payload: { a: 1 },
  });
  expect(sent.statusCode).toBe(202);
  const source = await p.claim();
  await failing(() => completeRun(t.kernel, p.scope, source.id, 1, { input: { a: 1 } }));
  const works = () =>
    t.db
      .selectFrom("run")
      .select("input")
      .where("workspace_id", "=", p.workspace)
      .where("script_path", "=", "work")
      .execute();
  const events = async () =>
    (
      await t.db
        .selectFrom("event")
        .select("name")
        .where("source_id", "=", source.id)
        .orderBy("id")
        .execute()
    ).map((one) => one.name);
  return { p, source, works, events };
}

const later = (seconds: number) => Date.now() + seconds * 1000;

describe("an answer that could not be passed on", () => {
  test.each([
    ["the trigger was read", withoutTriggers],
    ["its run was started", withoutQueue],
  ])(
    "because the database failed as %s is passed on by the next sweep, once",
    async (_when, failing) => {
      const { p, source, works, events } = await delivered(failing);
      expect(await works()).toEqual([]);
      expect(await events()).toEqual([]);
      // The replica that has it comes first.
      expect(await passOnAnswers(t.kernel)).toBe(0);
      // Two replicas at once, and once more after.
      await Promise.all([passOnAnswers(t.kernel, later(60)), passOnAnswers(t.kernel, later(60))]);
      await passOnAnswers(t.kernel, later(60));
      expect(await works()).toEqual([{ input: { a: 1 } }]);
      expect((await p.run(source.id)).status).toBe("succeeded");
      expect(await events()).toEqual(["platform/run-succeeded"]);
    },
  );

  test("still waits while the database fails, and after an hour its run fails and says so", async () => {
    const { p, source, works, events } = await delivered();
    await withoutTriggers(() => passOnAnswers(t.kernel, later(60)));
    expect((await p.run(source.id)).status).toBe("succeeded");
    expect(await events()).toEqual([]);
    await withoutTriggers(() => passOnAnswers(t.kernel, later(2 * 3600)));
    const row = await p.run(source.id);
    expect(row.status).toBe("failed");
    expect((row.error as { message: string }).message).toContain("Nothing was started");
    expect(await works()).toEqual([]);
    expect(await events()).toEqual(["platform/run-failed"]);
  });

  test("of a polling source holds its next look back, so that no item is given twice", async () => {
    const p = await place(t, [
      script("work"),
      manifest("trigger_source", "inbox", { entry: "work", mode: "poll" }),
      manifest("schedule", "often", { script: "work", cron: "* * * * *", source: "inbox" }),
    ]);
    const looks = async () =>
      (
        await t.db
          .selectFrom("run")
          .select("input")
          .where("workspace_id", "=", p.workspace)
          .where("script_path", "=", "inbox")
          .orderBy("id")
          .execute()
      ).map((one) => (one.input as { cursor: unknown }).cursor);
    const fireIn = (minutes: number) =>
      fireDueSchedules(t.kernel, new Date(Date.now() + minutes * 60_000));
    await fireIn(2);
    const source = await p.claim();
    await withoutTriggers(() =>
      completeRun(t.kernel, p.scope, source.id, 1, { items: [{ n: 1 }], cursor: 7 }),
    );
    await fireIn(4);
    expect(await looks()).toEqual([null]);
    await passOnAnswers(t.kernel, later(60));
    await fireIn(6);
    expect(await looks()).toEqual([null, 7]);
  });

  test("does not wait on an instance its tenant is imported into", async () => {
    const { p, source, works } = await delivered();
    const other = await startTestApp();
    try {
      const passphrase = "correct horse battery staple";
      const out = await t.admin.post(`/tenants/${p.tenant}/exports`, { passphrase, history: true });
      expect(out.status, JSON.stringify(out.body)).toBe(200);
      const moved = await other.admin.upload(
        "/instance/tenant-imports",
        out.bytes,
        "application/x-tar",
        { "x-export-passphrase": passphrase },
      );
      expect(moved.status, JSON.stringify(moved.body)).toBe(201);
      const row = await other.db
        .selectFrom("run")
        .select(["status", "relay_pending_since"])
        .where("id", "=", source.id)
        .executeTakeFirstOrThrow();
      expect(row).toEqual({ status: "succeeded", relay_pending_since: null });
      expect(await passOnAnswers(other.kernel, later(60))).toBe(0);
      // It is passed on where it was given.
      expect(await passOnAnswers(t.kernel, later(60))).toBe(1);
      expect(await works()).toHaveLength(1);
    } finally {
      await other.stop();
    }
  }, 60_000);

  test("is not looked for in a run that ended before answers were marked", async () => {
    const { source, works } = await delivered();
    await sql`update run set relay_pending_since = null where id = ${source.id}`.execute(t.db);
    expect(await passOnAnswers(t.kernel, later(60))).toBe(0);
    expect(await works()).toEqual([]);
  });
});
