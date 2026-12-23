import { createHmac } from "node:crypto";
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
const holds = holdsOf(() => t);
beforeAll(async () => {
  t = await startTestApp();
});
afterEach(() => holds.restore());
afterAll(async () => {
  await t?.stop();
});

/** Resolves when a call has met a deploy that holds the workspace. */
function meetsDeploy() {
  // biome-ignore lint/suspicious/noExplicitAny: a stand-in that looks at how a start ends
  const db = t.kernel.db as any;
  const transaction = db.transaction;
  return new Promise<void>((met) => {
    db.transaction = () => ({
      execute: (work: unknown) =>
        transaction
          .call(db)
          .execute(work)
          .catch((error: { code?: string }) => {
            if (error.code === "55P03") {
              db.transaction = transaction;
              met();
            }
            throw error;
          }),
    });
  });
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
async function called(kind: Kind) {
  const p = await place(t, letters(kind, "intake"));
  const listed = (await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[];
  const url = new URL(listed.find((one) => one.url)?.url as string);
  const call = (headers: Record<string, string> = {}, letter = "a") =>
    t.app.inject({
      method: "POST",
      url: url.pathname,
      headers: {
        host: url.host,
        origin: url.origin,
        "content-type": kind === "form" ? "application/x-www-form-urlencoded" : "application/json",
        ...headers,
      },
      payload: kind === "form" ? "letter=a" : { letter },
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
  const renamed = (trx: TestApp["db"]) =>
    trx
      .selectFrom("trigger_state")
      .select("node_id")
      .where("workspace_id", "=", p.workspace)
      .where("node_id", "=", "arrived")
      .executeTakeFirst();
  /** The call comes when the deploy of `next` has done its work and is about to commit. */
  const during = async (next: ReturnType<typeof letters>, done = renamed, letter = "a") => {
    const deploy = holds.beforeCommit(done);
    const deployed = p.deploy(next);
    await deploy.reached;
    const met = meetsDeploy();
    const answered = call({}, letter);
    await Promise.race([met, answered]);
    deploy.open();
    await deployed;
    return answered;
  };
  return { p, call, rows, during };
}

describe.each(["webhook", "form"] as const)("a %s", (kind) => {
  const ok = kind === "form" ? 200 : 202;

  test("that is called while a deploy renames its step starts the flow from the new name", async () => {
    const at = await called(kind);
    const answer = await at.during(letters(kind, "arrived"));
    expect(answer.statusCode, answer.body).toBe(ok);
    expect(await at.rows()).toMatchObject({
      flows: ["arrived"],
      starts: [{ node_id: "arrived", last_fired_at: expect.any(Date) }],
      refusals: [],
    });
  });

  test("whose step is renamed as its run starts keeps when it was last fired", async () => {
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
    const deployed = at.p.deploy(letters(kind, "arrived"));
    await holds.waiting();
    start.open();
    expect((await answered).statusCode).toBe(ok);
    await deployed;
    await until(async () => (await at.rows()).starts[0]?.last_fired_at);
    expect(await at.rows()).toMatchObject({ flows: ["intake"], starts: [{ node_id: "arrived" }] });
  });

  test("that a deploy takes away as it is called starts nothing", async () => {
    const at = await called(kind);
    const gone = async (trx: TestApp["db"]) =>
      !(await trx
        .selectFrom("trigger_state")
        .select("node_id")
        .where("workspace_id", "=", at.p.workspace)
        .where("enabled", "=", true)
        .executeTakeFirst());
    const answer = await at.during(letters(kind), gone as never);
    expect(answer.statusCode).toBe(kind === "form" ? 409 : 404);
    expect((await at.rows()).flows).toEqual([]);
  });
});

test("a webhook with a source hands its source the step's new name", async () => {
  const at = await called("source");
  const answer = await at.during(letters("source", "arrived"));
  expect(answer.statusCode, answer.body).toBe(202);
  expect((await at.rows()).runs).toMatchObject([
    { trigger: "letters#arrived", relay: { node: "arrived", mode: "webhook" } },
  ]);
});

test("a call that is refused as it starts is kept under the step's new name", async () => {
  const at = await called("webhook");
  // The database cannot hold a null character.
  const answer = await at.during(letters("webhook", "arrived"), undefined, "\u0000");
  expect(answer.statusCode, answer.body).toBe(400);
  expect(await at.rows()).toMatchObject({ flows: [], refusals: ["arrived: input"] });
});

/** Does `change` after a call was checked, before the transaction that starts its run. */
function betweenCheckAndStart(change: () => Promise<unknown>) {
  // biome-ignore lint/suspicious/noExplicitAny: a stand-in for a slow start
  const db = t.kernel.db as any;
  const transaction = db.transaction;
  db.transaction = () => ({
    execute: async (work: unknown) => {
      db.transaction = transaction;
      await change();
      return transaction.call(db).execute(work);
    },
  });
}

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
    betweenCheckAndStart(() => setSecret(at, "new"));
    expect((await at.call(signedWith("old"))).statusCode).toBe(401);
    expect(await at.rows()).toMatchObject({ flows: [], refusals: ["intake: signature"] });
    expect((await at.call(signedWith("new"))).statusCode).toBe(202);
    expect((await at.rows()).flows).toEqual(["intake"]);
  });

  test("a webhook that a deploy gives a signature in that moment needs it", async () => {
    const at = await called("webhook");
    await setSecret(at, "new");
    const answer = await at.during(letters("webhook", "arrived", { verify }));
    expect(answer.statusCode).toBe(401);
    expect(await at.rows()).toMatchObject({ flows: [], refusals: ["arrived: signature"] });
  });

  test("a webhook that is paused in that moment starts nothing", async () => {
    const at = await called("webhook");
    betweenCheckAndStart(() =>
      t.db
        .updateTable("workspace")
        .set({ triggers_paused: true })
        .where("id", "=", at.p.workspace)
        .execute(),
    );
    expect((await at.call()).statusCode).toBe(503);
    expect((await at.rows()).flows).toEqual([]);
  });

  test("a form that asks for a sign-in from that moment is not sent without one", async () => {
    const at = await called("form");
    const answer = await at.during(letters("form", "arrived", { access: "signed_in" }));
    expect(answer.statusCode).toBe(409);
    expect(answer.body).toContain("The form changed while it was sent. Send it again.");
    // What the person wrote is still in it.
    expect(answer.body).toContain('value="a"');
    expect((await at.rows()).flows).toEqual([]);
  });

  test("a webhook waits a few seconds for a deploy, and then asks its sender to try again", async () => {
    const at = await called("webhook");
    const deploy = holds.beforeStarts();
    const deployed = at.p.deploy(letters("webhook", "arrived"));
    await deploy.reached;
    const began = Date.now();
    const answer = await at.call();
    expect(answer.statusCode).toBe(503);
    expect(answer.json().code).toBe("webhook_changing");
    expect(Date.now() - began).toBeLessThan(8_000);
    deploy.open();
    await deployed;
    expect((await at.call()).statusCode).toBe(202);
    expect((await at.rows()).flows).toEqual(["arrived"]);
  });

  test("a form waits a few seconds for a deploy, and then keeps what the person wrote", async () => {
    const at = await called("form");
    const deploy = holds.beforeStarts();
    const deployed = at.p.deploy(letters("form", "arrived"));
    await deploy.reached;
    const answer = await at.call();
    expect(answer.statusCode).toBe(503);
    expect(answer.body).toContain("The app is being updated. Send the form again in a moment.");
    expect(answer.body).toContain('value="a"');
    deploy.open();
    await deployed;
    expect((await at.call()).statusCode).toBe(200);
    expect((await at.rows()).flows).toEqual(["arrived"]);
  });

  test.each(["webhook", "form"] as const)(
    "a %s that waits holds no connection, so others are answered",
    async (kind) => {
      const at = await called(kind);
      const other = await called(kind);
      const deploy = holds.beforeStarts();
      const deployed = at.p.deploy(letters(kind, "arrived"));
      await deploy.reached;
      // More than the pool has connections, and fewer than a form takes in a minute.
      const met = meetsDeploy();
      const waiting = Array.from({ length: 10 }, () => at.call());
      await met;
      const began = Date.now();
      const ok = kind === "form" ? 200 : 202;
      expect((await other.call()).statusCode).toBe(ok);
      expect((await t.admin.get(`${other.p.ws}/triggers`)).status).toBe(200);
      expect(Date.now() - began).toBeLessThan(2_000);
      deploy.open();
      await deployed;
      for (const answer of await Promise.all(waiting)) expect(answer.statusCode).toBe(ok);
      expect((await at.rows()).flows).toEqual(Array(10).fill("arrived"));
    },
  );
});
