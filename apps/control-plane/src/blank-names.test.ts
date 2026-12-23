import { afterAll, beforeAll, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** A name of only spaces is refused, and the spaces around a name are not kept (#1412). */

let t: TestApp;
let alice: Client;
let T: string;
let W: string;
beforeAll(async () => {
  t = await startTestApp();
  const made = await tenantWith(t, "blank", ["alice"]);
  alice = made.clients.alice as Client;
  T = `/tenants/${made.id}`;
  const dev = await alice.post(`${T}/workspaces`, { slug: "dev", name: "Dev", type: "dev" });
  W = `${T}/workspaces/${dev.body.id}`;
}, 120_000);
afterAll(() => t?.stop());

type Send = (name: string) => ReturnType<Client["post"]>;
let next = 0;
const slug = () => `s-${++next}`;
const names: [what: string, send: Send, field?: string][] = [
  ["a tenant", (name) => t.admin.post("/tenants", { slug: slug(), name })],
  ["a tenant, renamed", (name) => alice.patch(T, { name })],
  ["a workspace", (name) => alice.post(`${T}/workspaces`, { slug: slug(), name, type: "dev" })],
  ["a workspace, renamed", (name) => alice.patch(W, { name })],
  ["a group", (name) => alice.post(`${T}/groups`, { name })],
  ["a service account", (name) => alice.post(`${T}/service-accounts`, { name })],
  ["a worker credential", (name) => alice.post(`${T}/worker-credentials`, { name })],
  [
    "an operator's service account",
    (name) => t.admin.post("/instance/service-accounts", { name, role: "instance_reader" }),
  ],
  ["a dashboard", (title) => alice.post(`${W}/dashboards`, { title }), "title"],
  [
    "a saved view",
    (name) => alice.post("/me/views", { tenantId: T.split("/")[2], list: "runs", name, state: {} }),
  ],
];

test.each(names)("%s", async (_, send, field = "name") => {
  const blank = await send("   ");
  expect(blank.status, JSON.stringify(blank.body)).toBe(400);
  expect(blank.body.errors).toEqual([
    { path: `/body/${field}`, message: "must NOT have fewer than 1 characters" },
  ]);
  const spaced = await send("  North  side ");
  expect(spaced.status, JSON.stringify(spaced.body)).toBeLessThan(300);
  if (field in spaced.body) expect(spaced.body[field]).toBe("North  side");
});

test("a name that fits once its spaces are removed is taken", async () => {
  expect((await alice.patch(W, { name: ` ${"n".repeat(200)} ` })).body.name).toBe("n".repeat(200));
  expect((await alice.patch(W, { name: "n".repeat(201) })).status).toBe(400);
});
