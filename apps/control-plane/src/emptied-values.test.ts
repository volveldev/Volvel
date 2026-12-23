import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** A 0, "" or false that the check of a request would turn into null is refused (#1411). */

let t: TestApp;
let alice: Client;
let T: string;
let dev: string;
let prod: string;
const W = () => `${T}/workspaces/${dev}`;

beforeAll(async () => {
  t = await startTestApp();
  const made = await tenantWith(t, "emptied", ["alice"]);
  alice = made.clients.alice as Client;
  T = `/tenants/${made.id}`;
  const workspace = async (slug: string, type: string) =>
    (await alice.post(`${T}/workspaces`, { slug, name: slug, type })).body.id as string;
  dev = await workspace("dev", "dev");
  prod = await workspace("prod", "production");
}, 120_000);
afterAll(() => t?.stop());

type Answer = Awaited<ReturnType<Client["put"]>>;
/** Refused for these fields of the body, and for no other. */
function refusedFor(answer: Answer, ...fields: string[]) {
  expect(answer.status, JSON.stringify(answer.body)).toBe(400);
  expect(answer.body.code).toBe("validation_failed");
  expect(answer.body.errors.map((one: { path: string }) => one.path)).toEqual(
    fields.map((field) => `/body/${field}`),
  );
}

describe("a 0 or an empty value that is sent for a value or null", () => {
  test("does not take the assistant's cap or key away", async () => {
    const at = `${T}/assistant/settings`;
    const set = await alice.put(at, { provider: "anthropic", monthlyCapTokens: 5000 });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    await sql`update tenant_assistant set credential = '\\x01'::bytea, model = 'm', enabled = true`.execute(
      t.db,
    );
    for (const value of [0, "", false]) {
      refusedFor(await alice.put(at, { monthlyCapTokens: value }), "monthlyCapTokens");
    }
    refusedFor(await alice.put(at, { key: "" }), "key");
    refusedFor(await alice.put(at, { key: "", monthlyCapTokens: 0 }), "key", "monthlyCapTokens");
    expect((await alice.get(at)).body).toMatchObject({
      monthlyCapTokens: 5000,
      keySet: true,
      enabled: true,
    });
    // What clears it is null, and a number written as text is still a number.
    expect((await alice.put(at, { monthlyCapTokens: "7" })).body.monthlyCapTokens).toBe(7);
    expect((await alice.put(at, { monthlyCapTokens: null })).body.monthlyCapTokens).toBeNull();
  });

  test("does not put a kept period back to the default", async () => {
    const at = `${T}/retention`;
    expect((await alice.put(at, { eventsDays: 3650 })).status).toBe(200);
    refusedFor(await alice.put(at, { eventsDays: 0 }), "eventsDays");
    refusedFor(await alice.put(at, { eventsDays: "" }), "eventsDays");
    const kept = await sql<{ days: number }>`select events_days as days from tenant_retention`
      .execute(t.db)
      .then(({ rows }) => rows[0]?.days);
    expect(kept).toBe(3650);
  });

  test("does not unlink a workspace", async () => {
    expect((await alice.patch(W(), { linkedWorkspaceId: prod })).status).toBe(200);
    refusedFor(await alice.patch(W(), { linkedWorkspaceId: "" }), "linkedWorkspaceId");
    expect((await alice.get(W())).body.linkedWorkspaceId).toBe(prod);
    expect((await alice.patch(W(), { linkedWorkspaceId: null })).status).toBe(200);
    expect((await alice.get(W())).body.linkedWorkspaceId).toBeNull();
  });

  test("does not remove a data source's password or pool", async () => {
    const at = `${W()}/data-source-bindings/erp`;
    const config = { host: "erp.example.com", port: 5432, database: "erp", user: "reader" };
    const drafted = await alice.put(`${W()}/drafts/erp`, {
      kind: "data_source",
      schemaVersion: 1,
      body: { connector: "postgres" },
      create: true,
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBeLessThan(300);
    const set = await alice.put(at, { config, password: "s3cret", pool: "onsite" });
    expect(set.status, JSON.stringify(set.body)).toBe(204);
    refusedFor(await alice.put(at, { config, password: "" }), "password");
    refusedFor(await alice.put(at, { config, pool: "" }), "pool");
    const [bound] = (await alice.get(`${W()}/data-source-bindings`)).body.items;
    expect(bound).toMatchObject({ path: "erp", hasPassword: true, pool: "onsite" });
  });

  test("is refused for the repository's token and branches", async () => {
    const at = `${T}/git-repository`;
    const url = "https://git.example.com/clinic.git";
    refusedFor(await alice.put(at, { url, token: "" }), "token");
    refusedFor(
      await alice.put(at, { url, token: "x", releaseBranch: "", tenantBranch: "" }),
      "releaseBranch",
      "tenantBranch",
    );
  });

  test("says what to send", async () => {
    const answer = await alice.put(`${T}/retention`, { runsDays: "" });
    expect(answer.body.detail).toBe("The request body is not valid.");
    expect(answer.body.errors[0].message).toBe(
      '"" is not a value that this field takes. To clear the field, send null.',
    );
  });
});

test("a 0, an empty text and a false are kept where they are values", async () => {
  const table = {
    kind: "table",
    schemaVersion: 1,
    ownership: "ui",
    body: {
      columns: { note: { type: "text" }, amount: { type: "integer" }, done: { type: "boolean" } },
    },
  };
  const made = await alice.put(`${W()}/resources/things`, table);
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  const row = { note: "", amount: 0, done: false };
  const added = await alice.post(`${W()}/rows/things`, row);
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  expect(added.body.items[0]).toMatchObject(row);
  // An open object inside a body that also has a field for a value or null.
  const draft = await alice.put(`${W()}/drafts/empties`, {
    kind: "table",
    schemaVersion: 1,
    title: null,
    body: { columns: { note: { type: "text", required: false } } },
    create: true,
  });
  expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
});
