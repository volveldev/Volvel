import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { completeRun } from "./kernel/execution/runs.js";
import { fireDueSchedules } from "./kernel/execution/triggers.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, place, script } from "./testing-flows.js";

/**
 * A schedule that passes over its time while its last run goes finds that run after a deploy that
 * moved or renamed what started it (#1038). No worker runs here, so what starts stays going.
 */
let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

const fireIn = (minutes: number) =>
  fireDueSchedules(t.kernel, new Date(Date.now() + minutes * 60_000));

const flow = (path: string, step: string, key?: string) =>
  manifest(
    "flow",
    path,
    {
      nodes: {
        [step]: {
          type: "trigger",
          trigger: { type: "schedule", cron: "* * * * *" },
          ...(key ? { key } : {}),
        },
        work: { type: "script", script: "work" },
      },
      edges: [{ from: step, to: "work" }],
    },
    "nightly",
  );
const schedule = (path: string, more: Record<string, unknown> = {}) =>
  manifest(
    "schedule",
    path,
    { script: "work", cron: "* * * * *", overlap: "skip", ...more },
    "nightly",
  );
const model = (path: string) =>
  manifest(
    "model",
    path,
    { sql: "select 1 as n", triggers: [{ type: "schedule", cron: "* * * * *" }] },
    "totals",
  );
const source = manifest("trigger_source", "inbox", { entry: "work", mode: "poll" });

const cases = {
  "a flow moved to a folder": [
    [flow("nightly", "tick")],
    [flow("billing/nightly", "tick")],
    "flow_run",
  ],
  "a flow whose schedule start got another name, and its old one as its key": [
    [flow("nightly", "tick")],
    [flow("nightly", "tock", "tick")],
    "flow_run",
  ],
  "a schedule moved to a folder": [[schedule("nightly")], [schedule("billing/nightly")], "run"],
  "a schedule with a source moved to a folder": [
    [source, schedule("nightly", { source: "inbox" })],
    [source, schedule("billing/nightly", { source: "inbox" })],
    "run",
  ],
  "a model moved to a folder": [[model("totals")], [model("sales/totals")], "pipeline_run"],
} as const;

describe("its next time is passed over while its run goes", () => {
  test.each(Object.entries(cases))("%s", async (_name, [before, after, table]) => {
    const p = await place(t, [script("work"), ...before]);
    const count = async () =>
      (
        await t.db
          .selectFrom(table as "run")
          .select("id")
          .where("workspace_id", "=", p.workspace)
          .execute()
      ).length;
    await fireIn(2);
    await fireIn(4);
    expect(await count()).toBe(1);
    await p.deploy([script("work"), ...after]);
    await fireIn(6);
    expect(await count()).toBe(1);
    await t.db.updateTable("trigger_state").set({ enabled: false }).execute();
  });

  test("a schedule with a source, moved while what its source found goes", async () => {
    const manifests = (path: string) => [
      script("work"),
      source,
      schedule(path, { source: "inbox" }),
    ];
    const p = await place(t, manifests("nightly"));
    const looks = async () =>
      (
        await t.db
          .selectFrom("run")
          .select("id")
          .where("workspace_id", "=", p.workspace)
          .where("script_path", "=", "inbox")
          .execute()
      ).length;
    await fireIn(2);
    const found = await p.claim();
    await completeRun(t.kernel, p.scope, found.id, 1, { items: [{ n: 1 }], cursor: 1 });
    await fireIn(4);
    expect(await looks()).toBe(1);
    await p.deploy(manifests("billing/nightly"));
    await fireIn(6);
    expect(await looks()).toBe(1);
    await t.db.updateTable("trigger_state").set({ enabled: false }).execute();
  });

  test("another start of the same flow does not hold it back", async () => {
    const both = manifest("flow", "two", {
      nodes: {
        first: { type: "trigger", trigger: { type: "schedule", cron: "* * * * *" } },
        second: { type: "trigger", trigger: { type: "schedule", cron: "* * * * *" } },
        work: { type: "script", script: "work" },
      },
      edges: [
        { from: "first", to: "work" },
        { from: "second", to: "work" },
      ],
    });
    const p = await place(t, [script("work"), both]);
    await fireIn(2);
    await fireIn(4);
    const runs = await t.db
      .selectFrom("flow_run")
      .select("trigger_node")
      .where("workspace_id", "=", p.workspace)
      .execute();
    expect(runs.map((one) => one.trigger_node).sort()).toEqual(["first", "second"]);
    await t.db.updateTable("trigger_state").set({ enabled: false }).execute();
  });
});
