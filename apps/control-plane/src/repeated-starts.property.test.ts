import { randomUUID } from "node:crypto";
import { sql } from "@volvel/db";
import { isCommit, loseAnswers } from "@volvel/db/testing";
import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script } from "./testing-flows.js";

/**
 * A start that is sent again starts nothing again (#659): a webhook's delivery, a form's answer
 * and a start from an app or the API, for generated keys and orders, with repeats that arrive at
 * the same moment on connections of their own, and with commits whose answer is lost.
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;
/** Sends one start, with a key or with none, and gives the status and the run it is answered with. */
let ways: Record<string, (key?: string) => Promise<{ status: number; id?: string | undefined }>>;

const FIELDS = [{ name: "who", label: "Who", type: "text" }];
const flow = (path: string, trigger: Record<string, unknown>) =>
  manifest("flow", path, {
    nodes: { start: { type: "trigger", trigger }, done: { type: "set", values: { ok: "true" } } },
    edges: [{ from: "start", to: "done" }],
  });

beforeAll(async () => {
  t = await startTestApp({ maxConnections: 12 });
  p = await place(t, [
    script("work"),
    flow("by-hand", manual.trigger),
    flow("by-hook", { type: "webhook" }),
    flow("by-form", { type: "form", title: "Ask", fields: FIELDS }),
    manifest("trigger_source", "asked", { entry: "work", mode: "webhook", uses: {} }),
    manifest("trigger", "hooks/plain", { type: "webhook", script: "work" }),
    manifest("trigger", "hooks/asking", { type: "webhook", script: "work", source: "asked" }),
  ]);
  const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as {
    path: string;
    url?: string;
  }[];
  const at = (path: string) =>
    new URL(listed.find((one) => one.path === path)?.url as string).pathname;
  const { host } = new URL(listed.find((one) => one.path === "by-form")?.url as string);
  let caller = 0;
  /** Each request comes from an address of its own, as the limit of a webhook is for each. */
  const from = () => {
    caller += 1;
    return `10.${(caller >> 16) & 255}.${(caller >> 8) & 255}.${caller & 255}`;
  };
  const hook = (path: string) => async (key?: string) => {
    const said = await t.app.inject({
      method: "POST",
      url: at(path),
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": from(),
        ...(key ? { "idempotency-key": key } : {}),
      },
      payload: { a: 1 },
    });
    return { status: said.statusCode, id: said.json().runId };
  };
  const api = (route: string, what: Record<string, string>) => async (key?: string) => {
    const said = await t.admin.post(`${p.ws}/${route}`, {
      ...what,
      input: {},
      ...(key ? { idempotencyKey: key } : {}),
    });
    return { status: said.status, id: said.body.id };
  };
  ways = {
    "a webhook of a script": hook("hooks/plain"),
    "a webhook of a flow": hook("by-hook"),
    "a webhook with a source": hook("hooks/asking"),
    "a form": async (key) => {
      const said = await t.app.inject({
        method: "POST",
        url: at("by-form"),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          host,
          origin: `http://${host}`,
          "x-forwarded-for": from(),
        },
        payload: new URLSearchParams({ who: "Pat", ...(key ? { key } : {}) }).toString(),
      });
      return { status: said.statusCode };
    },
    "a script from an app": api("runs", { script: "work" }),
    "a flow from an app": api("flow-runs", { flow: "by-hand" }),
  };
}, 60_000);
afterAll(() => t?.stop());

/** How many runs and flow runs there are. */
const started = async () => {
  const { rows } = await sql<{ n: string }>`
    select (select count(*) from run) + (select count(*) from flow_run) as n
  `.execute(t.db);
  return Number(rows[0]?.n);
};
/** The connections are open already, as on an instance in use, so that what is sent at once meets. */
const warm = () =>
  Promise.all(Array.from({ length: 12 }, () => sql`select pg_sleep(0.02)`.execute(t.db)));

/** Deliveries by their key's number, or none. Each group is sent at once, one after the other. */
const deliveries = fc.array(
  fc.oneof(
    {
      weight: 3,
      arbitrary: fc.array(fc.option(fc.nat(2), { nil: undefined, freq: 4 }), {
        minLength: 1,
        maxLength: 6,
      }),
    },
    // The same one, four times or more at the same moment.
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.nat(2), fc.integer({ min: 4, max: 6 }))
        .map(([key, n]) => Array.from({ length: n }, () => key)),
    },
  ),
  { minLength: 1, maxLength: 4 },
);

async function holds(way: string, groups: (number | undefined)[][], lost: boolean[] = []) {
  const send = ways[way] as (typeof ways)[string];
  const names = Array.from({ length: 3 }, () => randomUUID());
  const before = await started();
  await warm();
  const answered = new Map<string, Set<string | undefined>>();
  const alone: (string | undefined)[] = [];
  let tries = 0;
  const restore = loseAnswers((one) => isCommit(one) && (lost.shift() ?? false));
  try {
    for (const group of groups) {
      await Promise.all(
        group.map(async (at) => {
          const key = at === undefined ? undefined : (names[at] as string);
          let said = await send(key);
          tries += 1;
          // Whoever has a key and hears of no success sends it again.
          while (key && said.status >= 500 && tries < 50) {
            said = await send(key);
            tries += 1;
          }
          if (!key && said.status >= 500) return;
          expect([200, 201, 202]).toContain(said.status);
          if (key) answered.set(key, (answered.get(key) ?? new Set()).add(said.id));
          else alone.push(said.id);
        }),
      );
    }
  } finally {
    restore();
  }
  // One run for each key, and every answer names it.
  expect([...answered.values()].map((ids) => ids.size)).toEqual([...answered].map(() => 1));
  const keyless = groups.flat().filter((one) => one === undefined).length;
  expect((await started()) - before).toBe(answered.size + keyless);
  if (way !== "a form") expect(new Set(alone).size).toBe(alone.length);
}

test.each([
  "a webhook of a script",
  "a webhook of a flow",
  "a webhook with a source",
  "a form",
  "a script from an app",
  "a flow from an app",
])(
  "%s: a repeat starts nothing, and is answered as the first was",
  async (way) => {
    await fc.assert(
      fc.asyncProperty(deliveries, (groups) => holds(way, groups)),
      runs(12),
    );
    // The commit went through, and its answer was lost: the sender hears of a failure.
    await fc.assert(
      fc.asyncProperty(
        deliveries.map((groups) => groups.map((group) => group.filter((one) => one !== undefined))),
        fc.array(fc.boolean(), { maxLength: 12 }),
        (groups, lost) => holds(way, groups, [...lost]),
      ),
      runs(8),
    );
  },
  PROPERTY_TIMEOUT,
);

test.each(["run", "flow_run"])(
  "%s: the database refuses a second row with a key, whatever starts it",
  async (table) => {
    await ways["a script from an app"]?.(randomUUID());
    await ways["a flow from an app"]?.(randomUUID());
    // A copy of the row, but for its id. The starts above wait for each other by a lock, and this
    // is what is left when one does not take it.
    const copy = sql`
      insert into ${sql.table(table)}
      select (jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid()))).*
      from ${sql.table(table)} r order by r.created_at desc limit 1
    `.execute(t.db);
    await expect(copy).rejects.toMatchObject({
      code: "23505",
      constraint: expect.stringContaining("idempotency_key"),
    });
  },
);
