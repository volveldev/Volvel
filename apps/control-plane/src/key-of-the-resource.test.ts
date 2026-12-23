import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Caller, workspaceTools } from "./kernel/tools/workspace-tools.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

/**
 * An idempotency key belongs to the script or flow it started, not to its path (#1169): not to
 * another that has the path now, and to the same one wherever it is.
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;

beforeAll(async () => {
  t = await startTestApp();
  p = await place(t, [script("still")]);
});
afterAll(async () => {
  await t?.stop();
});

/** Deploys these and no others: what is there without them is deleted. */
async function deployed(what: Parameters<typeof p.deploy>[0]) {
  const keys = new Set(what.map((one) => one.key ?? one.path));
  const there = await t.db
    .selectFrom("resource")
    .select(["key", "path"])
    .where("workspace_id", "=", p.workspace)
    .execute();
  await p.deploy(
    what,
    there.filter((one) => !keys.has(one.key)).map((one) => one.path),
  );
}

const flow = (path: string, key?: string) =>
  manifest(
    "flow",
    path,
    {
      nodes: { start: manual, done: { type: "set", values: { ok: "true" } } },
      edges: [{ from: "start", to: "done" }],
    },
    key,
  );
const work = (path: string, key?: string) => ({ ...script(path), ...(key ? { key } : {}) });

const KINDS = [
  { route: "runs", field: "script", of: work, prefix: "run" },
  { route: "flow-runs", field: "flow", of: flow, prefix: "start" },
] as const;

describe.each(KINDS)("a key sent to POST /$route", ({ route, field, of, prefix }) => {
  const send = async (path: string, idempotencyKey: string) => {
    const made = await t.admin.post(`${p.ws}/${route}`, {
      [field]: path,
      input: {},
      idempotencyKey,
    });
    return [made.status, made.body.id] as const;
  };

  test("starts the new one at the path of a renamed one, and still finds the first run of each", async () => {
    await deployed([of("one")]);
    const [status, first] = await send("one", "today");
    expect(status).toBe(201);
    await deployed([of("uno", "one")]);
    expect(await send("uno", "today")).toEqual([200, first]);
    expect(await send("one", "today")).toEqual([200, first]);

    // Another is made at the old path. It has not run with this key.
    await deployed([of("uno", "one"), of("one", "one-again")]);
    const [other, second] = await send("one", "today");
    expect(other).toBe(201);
    expect(second).not.toBe(first);
    expect(await send("one", "today")).toEqual([200, second]);
    // And the renamed one has, though its old path is not its own any more.
    expect(await send("uno", "today")).toEqual([200, first]);

    // Both move on, each with its runs.
    await deployed([of("eins", "one"), of("uno", "one-again")]);
    expect(await send("eins", "today")).toEqual([200, first]);
    expect(await send("uno", "today")).toEqual([200, second]);
  });

  test("starts one that was deleted and made again at the same path", async () => {
    await deployed([of("back")]);
    const [, first] = await send("back", "today");
    await deployed([script("still")]);
    await deployed([of("back")]);
    const [status, second] = await send("back", "today");
    expect(status).toBe(201);
    expect(second).not.toBe(first);
    expect(await send("back", "today")).toEqual([200, second]);
  });

  test("an agent's call with a key is the same", async () => {
    const caller: Caller = {
      principal: { type: "service_account", id: "00000000-0000-4000-8000-0000000000aa" },
      allowed: async () => true,
      allowedMany: async (_: string, targets: unknown[]) => targets.map(() => true),
      authorize: async () => {},
      mutate: (work: Parameters<Caller["mutate"]>[0]) =>
        t.db.transaction().execute((trx) => work(trx, async () => {})),
    } as unknown as Caller;
    const table = route === "runs" ? "run" : "flow_run";
    const call = async (path: string) => {
      const workspace = { id: p.workspace, tenantId: p.tenant } as never;
      const tools = await workspaceTools(t.kernel, caller, workspace, {
        via: "mcp",
        mask: "others",
      });
      const tool = tools.find((one) => one.name === `${prefix}_${path}`);
      if (!tool) throw new Error(`no tool: ${tools.map((one) => one.name).join()}`);
      let ended = false;
      const answer = tool.call({ idempotencyKey: "call" }).finally(() => {
        ended = true;
      });
      // The tool waits for the run to end.
      await until(async () => {
        await sql`update ${sql.table(table)} set status = 'succeeded', finished_at = now()
          where workspace_id = ${p.workspace} and finished_at is null`.execute(t.db);
        return ended;
      }, 20_000);
      const { runId, flowRunId } = (await answer) as { runId?: string; flowRunId?: string };
      return runId ?? flowRunId;
    };
    await deployed([of("ask")]);
    const first = await call("ask");
    expect(await call("ask")).toBe(first);
    await deployed([of("asked", "ask"), of("ask", "ask-again")]);
    const second = await call("ask");
    expect(second).not.toBe(first);
    expect(await call("ask")).toBe(second);
    expect(await call("asked")).toBe(first);
  });

  test("the database keeps one run for a key of a resource, and leaves runs without one free", async () => {
    await deployed([of("held")]);
    const [, id] = await send("held", "held");
    const table = route === "runs" ? "run" : "flow_run";
    const path = route === "runs" ? "script_path" : "flow_path";
    const again = (resource: string) =>
      sql`insert into ${sql.table(table)} select (jsonb_populate_record(r, jsonb_build_object(
          'id', gen_random_uuid(), ${sql.lit(path)}, 'elsewhere') || ${resource}::jsonb)).*
        from ${sql.table(table)} as r where id = ${id}`.execute(t.db);
    await expect(again("{}")).rejects.toMatchObject({ code: "23505" });
    await again('{"resource_id": null}');
    await again('{"resource_id": null}');
  });
});

test("a webhook's key is the webhook's: two of one script each start a run", async () => {
  const hook = (path: string) => manifest("trigger", path, { type: "webhook", script: "hooked" });
  await deployed([script("hooked"), hook("left"), hook("right")]);
  const urls = ((await t.admin.get(`${p.ws}/triggers`)).body.items as { url?: string }[])
    .map((one) => one.url)
    .filter((url): url is string => Boolean(url?.includes("/hooks/")));
  expect(urls).toHaveLength(2);
  const sent = async (url: string) => {
    const answer = await t.app.inject({
      method: "POST",
      url: new URL(url).pathname,
      headers: { "content-type": "application/json", "idempotency-key": "order-1" },
      payload: {},
    });
    expect(answer.statusCode, answer.body).toBe(202);
    return answer.json().runId as string;
  };
  const [left, right] = [await sent(urls[0] as string), await sent(urls[1] as string)];
  expect(left).not.toBe(right);
  expect(await sent(urls[0] as string)).toBe(left);
  expect(await sent(urls[1] as string)).toBe(right);
});
