import { afterAll, beforeAll, expect, test } from "vitest";
import { startPipelineRun } from "./kernel/pipelines.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, place } from "./testing-flows.js";

/**
 * An idempotency key counts for every model and pipeline of a workspace. The same request with it
 * gets the first run; another request is refused, and is not answered with what it did not ask for
 * (#1216).
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;

const visit = manifest("table", "visit", { columns: { at: { type: "timestamp" } } });
const model = (path: string, from = "visit", key?: string) =>
  manifest("model", path, { sql: `select at from "${from}"` }, key);
const daily = manifest("model", "daily", {
  sql: "select at, count(*) as visits from visit group by at",
  writeMode: "merge",
  mergeKey: ["at"],
  incremental: { by: "at" },
});
const base = [visit, model("one"), model("two", "one"), daily, model("clinic/a"), model("shop/a")];

beforeAll(async () => {
  t = await startTestApp();
  p = await place(t, base);
}, 60_000);
afterAll(async () => {
  await t?.stop();
});

let keys = 0;
const newKey = () => `key-${++keys}`;
const send = (body: object) => t.admin.post(`${p.ws}/models/run`, body);
async function started(body: object, status: 200 | 201) {
  const made = await send(body);
  expect(made.status, JSON.stringify(made.body)).toBe(status);
  return made.body.pipelineRun.id as string;
}
const first = (body: object) => started(body, 201);
const again = (body: object) => started(body, 200);
const count = async () => (await t.db.selectFrom("pipeline_run").select("id").execute()).length;

const june = { from: "2026-06-01", to: "2026-06-03" };
const REQUESTS: [name: string, body: object, words: string][] = [
  ["a model", { model: "one" }, 'the model "one" (run'],
  ["another model", { model: "two" }, 'the model "two" (run'],
  ["what reads it", { model: "one", downstream: true }, "with every model that reads it"],
  ["what it reads", { model: "two", upstream: true }, "with every model it reads"],
  ["up to a model", { model: "one", to: ["two"] }, 'up to "two"'],
  ["a full refresh", { model: "one", full: true }, "as a full refresh"],
  ["a pipeline", { pipeline: "clinic" }, 'the pipeline "clinic"'],
  ["another pipeline", { pipeline: "shop" }, 'the pipeline "shop"'],
  ["a range", { model: "daily", range: june }, "from 2026-06-01 to 2026-06-03 (run"],
  [
    "another range",
    { model: "daily", range: { ...june, to: "2026-06-02" } },
    "from 2026-06-01 to 2026-06-02",
  ],
  ["a slice", { model: "daily", range: june, slice: "week" }, "to 2026-06-03 by week"],
];

test.each(REQUESTS)(
  "%s: a repeat gets the first run, and any other request 409",
  async (_, body, words) => {
    const idempotencyKey = newKey();
    const id = await first({ ...body, idempotencyKey });
    const before = await count();
    expect(await again({ ...body, idempotencyKey })).toBe(id);
    for (const [name, other] of REQUESTS) {
      if (other === body) continue;
      const refused = await send({ ...other, idempotencyKey });
      expect([name, refused.status, refused.body.code]).toEqual([name, 409, "conflict"]);
      expect(refused.body.detail).toContain(words);
      expect(refused.body.detail).toContain(id);
    }
    expect(await count()).toBe(before);
  },
);

test("a repeat is the same request after a model was added to the pipeline", async () => {
  const idempotencyKey = newKey();
  const id = await first({ pipeline: "clinic", idempotencyKey });
  await p.deploy([...base, model("clinic/b")]);
  expect(await again({ pipeline: "clinic", idempotencyKey })).toBe(id);
});

test("a renamed model is the same, and another at its old path is not", async () => {
  await p.deploy([...base, model("old")]);
  const idempotencyKey = newKey();
  const id = await first({ model: "old", idempotencyKey });
  await p.deploy([...base, model("new", "visit", "old")]);
  expect(await again({ model: "new", idempotencyKey })).toBe(id);
  expect(await again({ model: "old", idempotencyKey })).toBe(id);
  await p.deploy([...base, model("new", "visit", "old"), model("old", "visit", "old-again")]);
  expect((await send({ model: "old", idempotencyKey })).status).toBe(409);
  expect(await again({ model: "new", idempotencyKey })).toBe(id);
});

test("a backfill from before its range was kept as sent is still found", async () => {
  const idempotencyKey = newKey();
  const id = await first({ model: "daily", range: june, idempotencyKey });
  await t.db
    .updateTable("pipeline_run")
    .set({ trigger_detail: "{}" })
    .where("id", "=", id)
    .execute();
  expect(await again({ model: "daily", range: june, idempotencyKey })).toBe(id);
  const later = { from: "2026-07-01", to: "2026-07-02" };
  expect((await send({ model: "daily", range: later, idempotencyKey })).status).toBe(409);
});

test("a trigger's key is its own: its time starts one run", async () => {
  const fire = (path: string) =>
    t.db.transaction().execute((trx) =>
      startPipelineRun(t.kernel, trx, {
        workspaceId: p.workspace,
        models: [path],
        trigger: { type: "manual" },
        startedBy: { type: "trigger", id: null },
        from: "trigger",
        idempotencyKey: "schedule:x::2026-06-01",
      }),
    );
  const made = await fire("one");
  expect(await fire("two")).toEqual({ ...made, existing: true });
});

test("the audit log marks a repeat as repeated, as it does for a script", async () => {
  const body = { model: "one", idempotencyKey: newKey() };
  const id = await first(body);
  await again(body);
  const entries = await t.db
    .selectFrom("audit_entry")
    .select(["action", "details"])
    .where("target_id", "=", id)
    .orderBy("id")
    .execute();
  expect(entries).toMatchObject([
    { action: "pipeline_run.started", details: { model: "one", repeated: false } },
    { action: "pipeline_run.started", details: { model: "one", repeated: true } },
  ]);
});

test("a slice left out is the day it means, or a partitioned model's own", async () => {
  await p.deploy([
    ...base,
    manifest("model", "monthly", {
      sql: "select at, count(*) as visits from visit group by at",
      incremental: { by: "at" },
      partition: "month",
    }),
  ]);
  for (const [model, slice] of [
    ["daily", "day"],
    ["monthly", "month"],
  ] as const) {
    const said = { model, range: june, slice };
    const unsaid = { model, range: june };
    for (const [one, two] of [
      [said, unsaid],
      [unsaid, said],
    ] as const) {
      const idempotencyKey = newKey();
      const id = await first({ ...one, idempotencyKey });
      expect(await again({ ...two, idempotencyKey })).toBe(id);
    }
  }
  const idempotencyKey = newKey();
  await first({ model: "daily", range: june, slice: "week", idempotencyKey });
  expect((await send({ model: "daily", range: june, idempotencyKey })).status).toBe(409);
});
