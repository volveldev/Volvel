// Text that holds a NUL, or half of a character. What a run or a task says is still recorded, and
// masked as it was. What a caller asks for with such text is refused with where it is, never a 500.
import { randomUUID } from "node:crypto";
import { type Bundle, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { queueTask } from "./kernel/execution/tasks.js";
import { createWorkerCredential } from "./kernel/execution/workers.js";
import { storableJson, unstorable } from "./kernel/storable.js";
import { startTestApp, type TestApp } from "./testing.js";

let t: TestApp;
const unsigned = {
  formatVersion: 1 as const,
  sdkVersion: "0.2.0",
  core: { min: "0.0.0", below: "99.0.0" },
  manifests: [
    {
      kind: "script",
      schemaVersion: 1,
      path: "greet",
      ownership: "code" as const,
      body: {
        entry: "greet",
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: [], secrets: ["KEY", "ODD_KEY"], variables: [] },
      },
    },
  ],
  code: "export const greet = { execute: async () => ({}) };",
};
const bundle: Bundle = { ...unsigned, digest: bundleDigest(unsigned) };

beforeAll(async () => {
  t = await startTestApp();
}, 60_000);
afterAll(async () => {
  await t?.stop();
});

const NUL = String.fromCharCode(0);
const HALF = "\ud83d"; // the first half of an emoji, as `text.slice(0, n)` leaves it
/** The values of the run's two secrets: a plain one, and one that itself holds a NUL. */
const KEY = "hunter-2-secret-value";
const ODD_KEY = `binary${NUL}key-material`;
let n = 0;
/** A claimed run, and what its worker reports of it. */
async function claimed() {
  const slug = `w${++n}`;
  const tenant = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  const base = `/tenants/${tenant}/workspaces`;
  const ws = (await t.admin.post(base, { slug: "main", name: "Main", type: "production" })).body
    .id as string;
  await t.admin.put(`${base}/${ws}/secrets/KEY`, { value: KEY });
  await t.admin.put(`${base}/${ws}/secrets/ODD_KEY`, { value: ODD_KEY });
  const up = await t.admin.post(`${base}/${ws}/bundles`, bundle);
  await t.admin.post(`${base}/${ws}/deployments`, { bundleId: up.body.id });
  const started = await t.admin.post(`${base}/${ws}/runs`, { script: "greet", input: {} });
  const run = (started.body.id ?? started.body.runId) as string;
  const { token } = await createWorkerCredential(t.db, { tenantId: tenant, name: "a" });
  const headers = { authorization: `Bearer ${token}` };
  await t.app.inject({
    method: "POST",
    url: "/api/v1/worker/claim",
    headers,
    payload: { workerId: randomUUID(), waitSeconds: 0 },
  });
  const send = async (path: string, payload: object) =>
    (await t.app.inject({ method: "POST", url: `/api/v1/worker/${path}`, headers, payload }))
      .statusCode;
  const report = (what: string, payload: object) => send(`runs/${run}/${what}`, payload);
  const read = async (more = "") => (await t.admin.get(`${base}/${ws}/runs/${run}${more}`)).body;
  return { report, read, send, run, tenant, ws, place: `${base}/${ws}` };
}
const line = (message: string, fields = {}) => ({
  time: "2026-12-22T00:00:00.000Z",
  level: "info",
  message,
  fields,
});

test.each([
  ["a NUL in the message", line(`a${NUL}b`)],
  ["a NUL in a field", line("x", { v: `a${NUL}b` })],
  ["half a character in a field", line("x", { v: `cut ${HALF}` })],
  ["control: plain text", line("x", { v: "whole 😀" })],
])("the log lines sent with %s are kept", async (_what, odd) => {
  const { report, read } = await claimed();
  expect(await report("logs", { attempt: 1, entries: [line("before"), odd, line("after")] })).toBe(
    204,
  );
  expect((await read("/logs")).items).toHaveLength(3);
});

test.each([
  ["a NUL", `bad ${NUL} byte`],
  ["half a character", `bad reply: ${HALF}`],
  ["control: plain text", "bad reply: 😀"],
])("a failure whose message holds %s ends the run", async (_what, message) => {
  const { report, read } = await claimed();
  expect(await report("fail", { attempt: 1, error: { message } })).toBe(200);
  expect(await read()).toMatchObject({
    status: "failed",
    error: { message: expect.stringMatching(/^bad/) },
  });
});

// ----- Masking sees what it saw before, and what cleaning leaves -----

/** Each way a secret can stand with a NUL, or half of a character, inside it or beside it. */
const SECRET_TEXTS: [string, string][] = [
  ["beside a NUL", `key ${NUL}${KEY}${NUL} end`],
  ["beside half a character", `key ${HALF}${KEY}${HALF} end`],
  ["with a NUL inside", `key ${KEY.slice(0, 6)}${NUL}${KEY.slice(6)} end`],
  ["with a NUL after each character", `key ${[...KEY].join(NUL)} end`],
  ["that itself holds a NUL", `key ${ODD_KEY} end`],
  ["that itself holds a NUL, with one more", `key ${ODD_KEY.replace(NUL, NUL + NUL)} end`],
];
const LEAKED = /hunter|secret-value|binary|key-material/;

test.each(SECRET_TEXTS)("a secret %s is masked in a log line", async (_what, text) => {
  const { report, run } = await claimed();
  const entries = [
    line(text, { v: text, [`pass${NUL}word`]: "typed-by-hand", deep: [{ v: text }] }),
  ];
  expect(await report("logs", { attempt: 1, entries })).toBe(204);
  // As stored, not only as shown.
  const kept = await t.db
    .selectFrom("run_log")
    .select(["message", "fields"])
    .where("run_id", "=", run)
    .executeTakeFirstOrThrow();
  expect(kept.message).toMatch(/^key .*\[redacted\].* end$/);
  expect(kept.fields).toMatchObject({ password: "[redacted]" });
  expect(JSON.stringify(kept)).not.toMatch(LEAKED);
  expect(JSON.stringify(kept)).not.toContain("typed-by-hand");
});

test.each(SECRET_TEXTS)("a secret %s is masked in a failure", async (_what, text) => {
  const { report, run } = await claimed();
  const error = { message: text, stack: `Error: ${text}\n    at x` };
  expect(await report("fail", { attempt: 1, error })).toBe(200);
  const kept = await t.db
    .selectFrom("run")
    .select("error")
    .where("id", "=", run)
    .executeTakeFirstOrThrow();
  expect(kept.error?.message).toMatch(/^key .*\[redacted\].* end$/);
  expect(JSON.stringify(kept)).not.toMatch(LEAKED);
});

test("a message cut in the middle of a character, or of a secret, is kept whole up to there", async () => {
  const { report, read, run } = await claimed();
  const emoji = `${"x".repeat(7999)}😀 and more`;
  const secret = `${NUL}${"x".repeat(7990)}${KEY}`;
  expect(await report("logs", { attempt: 1, entries: [line(emoji), line(secret)] })).toBe(204);
  const kept = await t.db
    .selectFrom("run_log")
    .select("message")
    .where("run_id", "=", run)
    .orderBy("id")
    .execute();
  expect(kept[0]?.message).toBe(`${"x".repeat(7999)}\ufffd`);
  expect(kept[1]?.message).toBe(`${"x".repeat(7990)}[redacted]`);
  expect(await report("fail", { attempt: 1, error: { message: emoji, stack: emoji } })).toBe(200);
  expect((await read()).error.message).toBe(`${"x".repeat(7999)}\ufffd`);
});

// ----- What else other systems say -----

test.each([
  ["fails", "fail", { error: { message: `reply: ${NUL}${HALF}` } }],
  ["succeeds", "complete", { result: { message: `reply: ${NUL}${HALF}` } }],
])("a task whose worker says it %s with such text ends", async (_what, how, body) => {
  const { send, tenant, ws } = await claimed();
  const task = await queueTask(t.db, {
    tenantId: tenant,
    workspaceId: ws,
    kind: "describe",
    request: {},
  });
  await send("claim", { workerId: randomUUID(), waitSeconds: 0, kinds: ["describe"] });
  expect(await send(`tasks/${task.id}/${how}`, body)).toBe(204);
  const kept = await t.db
    .selectFrom("task")
    .select(["status", "result", "error"])
    .where("id", "=", task.id)
    .executeTakeFirstOrThrow();
  expect(kept.status).toBe(how === "fail" ? "failed" : "succeeded");
  expect(kept.error ?? kept.result).toEqual({ message: "reply: \ufffd" });
});

test("a record nothing masks after keeps a mark where the NUL was, and dates as they were", () => {
  const at = new Date(0);
  expect(
    JSON.parse(storableJson({ at, said: `a${NUL}b`, cut: `c${HALF}`, whole: "\\u0000 😀" })),
  ).toEqual({ at: at.toISOString(), said: "a\ufffdb", cut: "c\ufffd", whole: "\\u0000 😀" });
  expect(unstorable({ [`a${NUL}`]: [1] })).toBe("a\ufffd");
  expect(unstorable({ a: [{ b: HALF }] })).toBe("a[0].b");
  expect(unstorable({ a: [{ b: "😀" }] })).toBeUndefined();
});

// ----- What a caller asks for -----

test("a NUL in a query or path parameter is refused, by name", async () => {
  const { place, tenant } = await claimed();
  for (const list of [
    `${place}/runs`,
    `${place}/flow-runs`,
    "/tenants",
    `/tenants/${tenant}/members`,
  ]) {
    const answer = await t.admin.get(`${list}?search=a%00b`);
    expect(answer.status, list).toBe(400);
    expect(answer.body.detail).toContain('The query parameter "search"');
    expect(answer.body.errors).toMatchObject([{ path: "/querystring/search" }]);
  }
  const param = await t.admin.get(`${place}/resources/a%00b`);
  expect(param.status).toBe(400);
  expect(param.body.errors[0].path).toMatch(/^\/params\//);
  expect((await t.admin.get(`${place}/runs?search=${encodeURIComponent("😀")}`)).status).toBe(200);
});

test.each([
  ["a NUL", `Ma${NUL}in`],
  ["a whole character", "Ma😀in"],
])("%s in the text of a body", async (_what, name) => {
  const { place } = await claimed();
  const answer = await t.admin.patch(place, { name });
  if (name.includes(NUL)) {
    expect(answer.status).toBe(400);
    expect(answer.body.errors).toMatchObject([{ path: "/body/name" }]);
    expect(answer.body.detail).toContain('at "name"');
  } else expect(answer.status).toBe(200);
});
