import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { holdKey } from "./kernel/execution/runs.js";
import { findForm, submitForm } from "./kernel/execution/triggers.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

/** The same start sent twice at the same moment, with one key: one run, and both are told it (#1031). */
let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;

beforeAll(async () => {
  t = await startTestApp();
  const flow = (path: string, trigger: Record<string, unknown>) =>
    manifest("flow", path, {
      nodes: { start: { type: "trigger", trigger }, done: { type: "set", values: { ok: "true" } } },
      edges: [{ from: "start", to: "done" }],
    });
  p = await place(t, [
    script("work"),
    flow("by-hand", manual.trigger),
    flow("by-form", {
      type: "form",
      title: "Ask",
      fields: [{ name: "who", label: "Who", type: "text" }],
    }),
    manifest("trigger", "hook", { type: "webhook", script: "work" }),
  ]);
});
afterAll(async () => {
  await t?.stop();
});

const ROUNDS = 5;

/** Sends four of the same start at once, a few times, each time with a key of its own. */
async function atOnce<A>(send: (key: string) => Promise<A>): Promise<A[][]> {
  // The connections are open already, as on an instance in use.
  await Promise.all(Array.from({ length: 8 }, () => t.admin.get(`${p.ws}/runs`)));
  const rounds: A[][] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    rounds.push(await Promise.all(Array.from({ length: 4 }, () => send(`order-${round}`))));
  }
  return rounds;
}

const each = <A>(value: A) => Array.from({ length: ROUNDS }, () => value);

describe("the same start sent four times at once", () => {
  test.each([
    ["runs", { script: "work" }],
    ["flow-runs", { flow: "by-hand" }],
  ])("%s: one is made, and the others are answered 200 with it", async (route, what) => {
    const rounds = await atOnce((idempotencyKey) =>
      t.admin.post(`${p.ws}/${route}`, { ...what, input: {}, idempotencyKey }),
    );
    expect(
      rounds.map((all) =>
        all
          .map((one) => one.status)
          .sort()
          .join(),
      ),
    ).toEqual(each("200,200,200,201"));
    expect(rounds.map((all) => new Set(all.map((one) => one.body.id)).size)).toEqual(each(1));
  });

  test("a webhook: each delivery is answered 202 with the same runId", async () => {
    const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[];
    const hook = new URL(listed.find((one) => one.url?.includes("/hooks/"))?.url as string);
    const rounds = await atOnce((key) =>
      t.app.inject({
        method: "POST",
        url: hook.pathname,
        headers: { "content-type": "application/json", "idempotency-key": key },
        payload: { a: 1 },
      }),
    );
    expect(rounds.map((all) => all.map((one) => one.statusCode).join())).toEqual(
      each("202,202,202,202"),
    );
    expect(rounds.map((all) => new Set(all.map((one) => one.json().runId)).size)).toEqual(each(1));
  });

  test("a form: each submission is answered with the one flow run", async () => {
    const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[];
    const token = listed.map((one) => /vxf_[^/?]+/.exec(one.url ?? "")?.[0]).find(Boolean);
    const form = await findForm(t.kernel, p.tenant, token as string);
    if (!form) throw new Error("no form");
    const rounds = await atOnce((key) =>
      submitForm(t.kernel, form, { who: "me" }, undefined, key).then(
        (made) => made.id,
        (error: Error) => error.message,
      ),
    );
    expect(rounds.map((all) => new Set(all).size)).toEqual(each(1));
  });
});

/** How many of this database's connections wait for a lock. */
const waiting = async () =>
  (
    await sql`select 1 from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`.execute(t.db)
  ).rows.length;

test("a start waits for one with the same key, and not for one with another key or none", async () => {
  let same: Promise<unknown> | undefined;
  await t.db.transaction().execute(async (trx) => {
    await holdKey(trx, p.workspace, "api:someone:held");
    const free = await Promise.all([
      t.admin.post(`${p.ws}/runs`, { script: "work", input: {}, idempotencyKey: "free" }),
      t.admin.post(`${p.ws}/runs`, { script: "work", input: {} }),
    ]);
    expect(free.map((one) => one.status)).toEqual([201, 201]);
    expect(await waiting()).toBe(0);
    same = t.db.transaction().execute((other) => holdKey(other, p.workspace, "api:someone:held"));
    await until(async () => (await waiting()) === 1);
  });
  await same;
});
