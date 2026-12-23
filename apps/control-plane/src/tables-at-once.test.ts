import { afterAll, beforeAll, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/**
 * Tables of one workspace made at the same moment. Each needs the workspace's schema, and the
 * right to use it, and Postgres refuses the second of two transactions that write either.
 */
let t: TestApp;
let tenant: string;
let alice: Client;

beforeAll(async () => {
  t = await startTestApp();
  const made = await tenantWith(t, "at-once", ["alice"]);
  tenant = made.id;
  alice = made.clients.alice as Client;
}, 90_000);
afterAll(() => t?.stop());

const NAMES = ["a", "b", "c", "d", "e", "f"];

/** Makes a table for each name, all at once, and says what each request got. */
async function makeAtOnce(workspace: string, prefix: string) {
  const answers = await Promise.all(
    NAMES.map((name) =>
      alice.put(`/tenants/${tenant}/workspaces/${workspace}/resources/${prefix}_${name}`, {
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body: { columns: { title: { type: "text" } } },
      }),
    ),
  );
  return answers.map((one) => one.status);
}

test("tables made at the same moment are all made: the first of a workspace, and later ones", async () => {
  const workspace = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id as string;
  const all = NAMES.map(() => 201);
  expect(await makeAtOnce(workspace, "first")).toEqual(all);
  expect(await makeAtOnce(workspace, "later")).toEqual(all);
  // The data role may use the schema: each table takes a row.
  for (const prefix of ["first", "later"]) {
    for (const name of NAMES) {
      const row = await alice.post(
        `/tenants/${tenant}/workspaces/${workspace}/rows/${prefix}_${name}`,
        { title: "kept" },
      );
      expect(row.status, `${prefix}_${name}`).toBe(201);
    }
  }
});
