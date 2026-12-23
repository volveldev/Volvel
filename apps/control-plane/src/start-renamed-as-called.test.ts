import { createHmac, randomUUID } from "node:crypto";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, place, script, until } from "./testing-flows.js";
import { holdsOf } from "./testing-holds.js";

/**
 * A webhook or a form whose step a deploy renames at the moment it is called: the address stays, so
 * the call starts the flow from the step's new name, and "last fired" and refusals are kept there.
 * When more than the name changes, the call is checked against the start that it runs.
 */
let t: TestApp;
let own: TestDatabase | undefined;
const holds = holdsOf(() => t);
beforeAll(async () => {
  t = await startTestApp();
});
afterEach(() => holds.restore());
afterAll(async () => {
  await t?.stop();
  await own?.drop();
});

/**
 * Does `change` at a moment of the next call: after the call was checked and before the transaction
 * that starts its run, or in that transaction, between the two times that the start is read.
 */
const MOMENTS = ["before its run starts", "while its run starts"] as const;
type Plugin = Parameters<TestApp["db"]["withPlugin"]>[0];
function changesAt(moment: (typeof MOMENTS)[number], change: () => Promise<unknown>, times = 1) {
  // biome-ignore lint/suspicious/noExplicitAny: a stand-in for a slow start
  const db = t.kernel.db as any;
  const transaction = db.transaction;
  let left = times;
  const execute = async (work: (trx: TestApp["db"]) => unknown) => {
    // The change has transactions of its own.
    db.transaction = transaction;
    left -= 1;
    if (moment === MOMENTS[0]) await change();
    let first = moment === MOMENTS[1];
    const afterFirstRead: Plugin = {
      transformQuery: ({ node }) => node,
      transformResult: async ({ result }) => {
        if (first) {
          first = false;
          await change();
        }
        return result;
      },
    };
    try {
      return await transaction
        .call(db)
        .execute((trx: TestApp["db"]) => work(trx.withPlugin(afterFirstRead)));
    } finally {
      if (left > 0) db.transaction = () => ({ execute });
    }
  };
  db.transaction = () => ({ execute });
}

type Kind = "webhook" | "source" | "form";
const TRIGGER = {
  webhook: { type: "webhook" },
  source: { type: "webhook", source: "inbox" },
  form: {
    type: "form",
    title: "Letters",
    fields: [{ name: "letter", label: "Letter", type: "text" }],
  },
};
const letters = (kind: Kind, step?: string, more: object = {}) => [
  script("work"),
  manifest("trigger_source", "inbox", { entry: "work", mode: "webhook" }),
  manifest("flow", "letters", {
    nodes: {
      ...(step
        ? { [step]: { type: "trigger", key: "in", trigger: { ...TRIGGER[kind], ...more } } }
        : {}),
      other: { type: "trigger", trigger: { type: "manual" } },
      done: { type: "set", values: { ok: "true" } },
    },
    edges: [step, "other"].flatMap((from) => (from ? [{ from, to: "done" }] : [])),
  }),
];

/** The flow with its start step `intake`, and what calls it. */
async function called(kind: Kind, tenant: object = {}) {
  const p = await place(t, letters(kind, "intake"), "production", tenant);
  const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[];
  const url = new URL(listed.find((one) => one.url)?.url as string);
  const call = (
    headers: Record<string, string> = {},
    letter = "a",
    more: Record<string, string> = {},
  ) =>
    t.app.inject({
      method: "POST",
      url: url.pathname,
      headers: {
        host: url.host,
        origin: url.origin,
        "content-type": kind === "form" ? "application/x-www-form-urlencoded" : "application/json",
        ...headers,
      },
      payload: kind === "form" ? new URLSearchParams({ letter, ...more }).toString() : { letter },
    });
  const rows = async () => ({
    flows: (
      await t.db
        .selectFrom("flow_run")
        .select("trigger_node")
        .where("workspace_id", "=", p.workspace)
        .execute()
    ).map((one) => one.trigger_node),
    runs: (
      await t.db
        .selectFrom("run")
        .select("trigger_detail")
        .where("workspace_id", "=", p.workspace)
        .execute()
    ).map((one) => one.trigger_detail),
    starts: await t.db
      .selectFrom("trigger_state")
      .select(["node_id", "last_fired_at"])
      .where("workspace_id", "=", p.workspace)
      .execute(),
    refusals: (
      await t.db
        .selectFrom("webhook_refusal")
        .select(["node_id", "reason"])
        .where("workspace_id", "=", p.workspace)
        .execute()
    ).map((one) => `${one.node_id}: ${one.reason}`),
  });
  return { p, call, rows };
}

describe.each(["webhook", "form"] as const)("a %s", (kind) => {
  const ok = kind === "form" ? 200 : 202;

  test.each(MOMENTS)(
    "whose step is renamed %s starts the flow from the new name",
    async (moment) => {
      const at = await called(kind);
      changesAt(moment, () => at.p.deploy(letters(kind, "arrived")));
      const answer = await at.call();
      expect(answer.statusCode, answer.body).toBe(ok);
      expect(await at.rows()).toMatchObject({
        flows: ["arrived"],
        starts: [{ node_id: "arrived", last_fired_at: expect.any(Date) }],
        refusals: [],
      });
    },
  );

  test("whose step is renamed once its run has started keeps when it was last fired", async () => {
    const at = await called(kind);
    const start = holds.beforeCommit((trx) =>
      trx
        .selectFrom("flow_run")
        .select("id")
        .where("workspace_id", "=", at.p.workspace)
        .executeTakeFirst(),
    );
    const answered = at.call();
    await start.reached;
    await at.p.deploy(letters(kind, "arrived"));
    start.open();
    expect((await answered).statusCode).toBe(ok);
    expect(await at.rows()).toMatchObject({
      flows: ["intake"],
      starts: [{ node_id: "arrived", last_fired_at: expect.any(Date) }],
    });
  });

  test.each(MOMENTS)("that a deploy takes away %s starts nothing", async (moment) => {
    const at = await called(kind);
    changesAt(moment, () => at.p.deploy(letters(kind)));
    const answer = await at.call();
    expect(answer.statusCode).toBe(404);
    if (kind === "form") {
      expect(answer.body).toContain("This form is not here");
      expect(answer.body).toContain("<dt>Letter</dt><dd>a</dd>");
    }
    expect((await at.rows()).flows).toEqual([]);
  });

  test.each(["has not come to the step", "has renamed the step and not ended"])(
    "does not wait for a deploy that %s",
    async (state) => {
      const at = await called(kind);
      const renamed = (trx: TestApp["db"]) =>
        trx
          .selectFrom("trigger_state")
          .select("node_id")
          .where("workspace_id", "=", at.p.workspace)
          .where("node_id", "=", "arrived")
          .executeTakeFirst();
      const deploy = state.startsWith("has not")
        ? holds.beforeStarts()
        : holds.beforeCommit(renamed);
      const deployed = at.p.deploy(letters(kind, "arrived"));
      await deploy.reached;
      const began = Date.now();
      // More than the pool has connections, and fewer than a form takes in a minute.
      const answers = Promise.all(Array.from({ length: 7 }, () => at.call()));
      const late = new Promise<"late">((resolve) => setTimeout(() => resolve("late"), 4_000));
      const first = await Promise.race([answers, late]);
      const took = Date.now() - began;
      deploy.open();
      await deployed;
      expect(first).not.toBe("late");
      expect(took).toBeLessThan(2_000);
      expect((await answers).map((answer) => answer.statusCode)).toEqual(Array(7).fill(ok));
      expect((await at.rows()).flows).toEqual(Array(7).fill("intake"));
      await until(async () => (await at.rows()).starts[0]?.last_fired_at);
    },
  );
});

test.each(MOMENTS)(
  "a webhook with a source hands it the new name of a step renamed %s",
  async (moment) => {
    const at = await called("source");
    changesAt(moment, () => at.p.deploy(letters("source", "arrived")));
    const answer = await at.call();
    expect(answer.statusCode, answer.body).toBe(202);
    expect((await at.rows()).runs).toMatchObject([
      { trigger: "letters#arrived", relay: { node: "arrived", mode: "webhook" } },
    ]);
  },
);

test.each(MOMENTS)(
  "a refused call is kept under the new name of a step renamed %s",
  async (moment) => {
    const at = await called("webhook");
    changesAt(moment, () => at.p.deploy(letters("webhook", "arrived")));
    // The database cannot hold a null character.
    const answer = await at.call({}, "\u0000");
    expect(answer.statusCode, answer.body).toBe(400);
    expect(await at.rows()).toMatchObject({ flows: [], refusals: ["arrived: input"] });
  },
);

test("each call beside deploys that rename the step starts one run, whole of one version", async () => {
  const at = await called("webhook");
  let deploying = true;
  const answers: number[] = [];
  const sender = async () => {
    // Fewer in all than a webhook takes in a minute.
    while (deploying && answers.length < 60) answers.push((await at.call()).statusCode);
  };
  const senders = [sender(), sender(), sender()];
  for (const name of ["arrived", "intake", "arrived", "intake", "arrived"]) {
    await at.p.deploy(letters("webhook", name));
  }
  deploying = false;
  await Promise.all(senders);
  expect(new Set(answers)).toEqual(new Set([202]));
  const runs = await t.db
    .selectFrom("flow_run")
    .select(["bundle_id", "trigger_node"])
    .where("workspace_id", "=", at.p.workspace)
    .execute();
  expect(runs).toHaveLength(answers.length);
  // Two bundles were deployed in turn, and each has one name for the step.
  const names = new Set(runs.map((run) => `${run.bundle_id} ${run.trigger_node}`));
  expect(names.size).toBe(new Set(runs.map((run) => run.bundle_id)).size);
});

describe("deploys that change the start at each try", () => {
  const always = async (kind: Kind) => {
    const at = await called(kind);
    const names = ["arrived", "intake", "arrived", "intake", "arrived"];
    changesAt(MOMENTS[1], () => at.p.deploy(letters(kind, names.shift())), names.length);
    return at;
  };

  test("a webhook asks its sender to send the request again", async () => {
    const at = await always("webhook");
    const answer = await at.call();
    expect(answer.statusCode).toBe(503);
    expect(answer.json().code).toBe("webhook_changing");
    expect(answer.headers["retry-after"]).toBe("1");
    expect((await at.rows()).flows).toEqual([]);
    expect((await at.call()).statusCode).toBe(202);
  });

  test("a form says so, and keeps what the person wrote", async () => {
    const at = await always("form");
    const answer = await at.call();
    expect(answer.statusCode).toBe(503);
    expect(answer.body).toContain("The app is being updated. Send the form again in a moment.");
    expect(answer.body).toContain('value="a"');
    expect((await at.rows()).flows).toEqual([]);
  });
});

test("a tenant with a database of its own: a step renamed as it is called starts the flow", async () => {
  own = await createTestDatabase();
  const registered = await t.admin.put("/instance/database-locations/letters-db", {
    connectionString: own.connectionString,
    description: "Letters' own database",
  });
  expect(registered.status, JSON.stringify(registered.body)).toBe(204);
  const at = await called("webhook", { dataLocation: "letters-db" });
  changesAt(MOMENTS[1], () => at.p.deploy(letters("webhook", "arrived")));
  expect((await at.call()).statusCode).toBe(202);
  expect((await at.rows()).flows).toEqual(["arrived"]);
});

describe("a call is checked against the start that it runs", () => {
  const verify = { scheme: "hmac-sha256", header: "x-signed", secret: "LETTERS_KEY" };
  const signedWith = (secret: string) => ({
    "x-signed": createHmac("sha256", secret)
      .update(JSON.stringify({ letter: "a" }))
      .digest("hex"),
  });
  const setSecret = async (at: { p: { ws: string } }, value: string) => {
    const answer = await t.admin.put(`${at.p.ws}/secrets/LETTERS_KEY`, { value });
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  };

  test("a webhook whose secret changes in that moment needs the new one", async () => {
    const at = await called("webhook");
    await setSecret(at, "old");
    await at.p.deploy(letters("webhook", "intake", { verify }));
    changesAt(MOMENTS[0], () => setSecret(at, "new"));
    expect((await at.call(signedWith("old"))).statusCode).toBe(401);
    expect(await at.rows()).toMatchObject({ flows: [], refusals: ["intake: signature"] });
    expect((await at.call(signedWith("new"))).statusCode).toBe(202);
    expect((await at.rows()).flows).toEqual(["intake"]);
  });

  test.each(MOMENTS)("a webhook that a deploy gives a signature %s needs it", async (moment) => {
    const at = await called("webhook");
    await setSecret(at, "new");
    changesAt(moment, () => at.p.deploy(letters("webhook", "arrived", { verify })));
    const answer = await at.call();
    expect(answer.statusCode).toBe(401);
    expect(await at.rows()).toMatchObject({ flows: [], refusals: ["arrived: signature"] });
  });

  test("a webhook that is paused in that moment starts nothing", async () => {
    const at = await called("webhook");
    changesAt(MOMENTS[0], () =>
      t.db
        .updateTable("workspace")
        .set({ triggers_paused: true })
        .where("id", "=", at.p.workspace)
        .execute(),
    );
    expect((await at.call()).statusCode).toBe(503);
    expect((await at.rows()).flows).toEqual([]);
  });

  test.each(MOMENTS)(
    "a form that a deploy gives a sign-in %s is not sent without one",
    async (moment) => {
      const at = await called("form");
      changesAt(moment, () => at.p.deploy(letters("form", "arrived", { access: "signed_in" })));
      const answer = await at.call();
      expect(answer.statusCode).toBe(401);
      // The answers are not kept at the sign-in, so the person can copy them first.
      expect(answer.body).toContain("Copy your answers first");
      expect(answer.body).toContain("<dt>Letter</dt><dd>a</dd>");
      expect(answer.body).toContain(`/sign-in?return=`);
      expect((await at.rows()).flows).toEqual([]);
    },
  );
});

describe("a form that a deploy gave other fields", () => {
  const text = (name: string, label: string, more: object = {}) => ({
    name,
    label,
    type: "text",
    ...more,
  });
  const NOTE = text("note", "Allergies");
  const CHANGED = "The form changed. Check your answers and send it again.";
  // As the page sends it, with the key that was made with the page.
  const PEANUTS = { note: "<b>Peanuts</b>", key: randomUUID() };
  const listed = (label: string) => `<dt>${label}</dt><dd>&lt;b&gt;Peanuts&lt;/b&gt;</dd>`;
  const asking = async (...fields: object[]) => {
    const at = await called("form");
    const asks = (...now: object[]) =>
      at.p.deploy(letters("form", "arrived", { fields: [text("letter", "Letter"), ...now] }));
    await asks(...fields);
    return { ...at, asks };
  };

  test.each(MOMENTS)(
    "%s is shown as it is now, with the answers that still have a field and those that have none",
    async (moment) => {
      const at = await asking(NOTE);
      changesAt(moment, () => at.asks(text("allergies", "Allergies now", { required: true })));
      const answer = await at.call({}, "a", PEANUTS);
      expect(answer.statusCode).toBe(409);
      expect(answer.body).toContain(CHANGED);
      expect(answer.body).toContain('name="letter" type="text" maxlength="500" value="a"');
      expect(answer.body).toContain("Allergies now");
      expect(answer.body).toContain(listed("Allergies"));
      expect(answer.body).not.toContain('name="note"');
      expect((await at.rows()).flows).toEqual([]);
      // Sent again from that page, it starts the flow.
      const again = await at.call({}, "a", { allergies: "Peanuts" });
      expect(again.statusCode).toBe(200);
      expect((await at.rows()).flows).toEqual(["arrived"]);
    },
  );

  test("while the page was open does not drop an answer without a word", async () => {
    const at = await asking(NOTE);
    await at.asks();
    const answer = await at.call({}, "a", PEANUTS);
    expect([answer.statusCode, answer.body.includes(CHANGED)]).toEqual([409, true]);
    expect(answer.body).toContain(listed("note"));
    expect((await at.rows()).flows).toEqual([]);
    // The form's own hidden fields, and a question left empty, are no answers.
    const empty = await at.call({}, "a", { note: " ", key: randomUUID(), website: "" });
    expect(empty.statusCode).toBe(200);
  });

  test("does not refuse a program, which sends no key of a page: what is no field is left out", async () => {
    const at = await asking();
    const answer = await at.call({}, "a", { note: "Peanuts" });
    expect(answer.statusCode).toBe(200);
    expect((await at.rows()).flows).toEqual(["arrived"]);
  });

  test("a form that is paused or gone shows the answers that it did not take", async () => {
    const at = await asking(NOTE);
    const NOT_SENT = "Your answers were not sent. Copy them if you still need them.";
    const pause = (triggers_paused: boolean) =>
      t.db
        .updateTable("workspace")
        .set({ triggers_paused })
        .where("id", "=", at.p.workspace)
        .execute();
    await pause(true);
    const paused = await at.call({}, "a", PEANUTS);
    expect(paused.statusCode).toBe(503);
    expect(paused.body).toContain(NOT_SENT);
    expect(paused.body).toContain(listed("Allergies"));
    await pause(false);
    await at.p.deploy(letters("form"));
    const gone = await at.call({}, "a", PEANUTS);
    expect(gone.statusCode).toBe(404);
    expect(gone.body).toContain(NOT_SENT);
    expect(gone.body).toContain(listed("note"));
    expect((await at.rows()).flows).toEqual([]);
  });

  test("an answer that its field cannot show any more is shown beside it", async () => {
    const at = await asking({ name: "note", label: "Allergies", type: "checkbox" });
    const ticked = await at.call({}, "a", PEANUTS);
    expect([ticked.statusCode, ticked.body.includes("checked")]).toEqual([409, false]);
    expect(ticked.body).toContain(listed("Allergies"));
    await at.asks({ name: "note", label: "Allergies", type: "select", options: ["None"] });
    const chosen = await at.call({}, "a", PEANUTS);
    expect(chosen.statusCode).toBe(400);
    expect(chosen.body).toContain(listed("Allergies"));
    expect(chosen.body).toContain("Choose one of the options.");
    expect((await at.rows()).flows).toEqual([]);
  });

  test("a form that needs a sign-in by now says so before the answers are gone", async () => {
    const at = await called("form");
    await at.p.deploy(letters("form", "arrived", { access: "signed_in" }));
    const answer = await at.call();
    expect(answer.statusCode).toBe(401);
    // By the name of the field: what the form asks is not shown without the sign-in.
    expect(answer.body).toContain("<dt>letter</dt><dd>a</dd>");
    expect((await at.call({}, "")).statusCode).toBe(303);
    expect((await at.rows()).flows).toEqual([]);
  });
});
