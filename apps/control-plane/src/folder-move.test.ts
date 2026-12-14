import { newId } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { pageNames } from "./kernel/folder-move.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * What stops a folder's move, and what undoes one (#765, decision 0031 §8): a move bigger than
 * the limit, a resource already at a new path, a draft that deletes something in the folder; and
 * deleting one draft of a move deletes the whole move. The move of Fernhill's own folder, its
 * deploy and the repository's next deploy are in packages/cli `folder-move.test.ts`.
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let alice: Client;
let made = 0;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;

interface Row {
  kind: string;
  path: string;
  body?: Record<string, unknown>;
}

async function workspace(): Promise<string> {
  made += 1;
  const created = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `move-${made}`,
    name: `Move ${made}`,
    type: "dev",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

/** Puts resources in the registry as a deploy leaves them. */
async function put(workspaceId: string, rows: Row[]) {
  for (let at = 0; at < rows.length; at += 500) {
    await t.db
      .insertInto("resource")
      .values(
        rows.slice(at, at + 500).map((row) => ({
          id: newId(),
          tenant_id: tenant,
          workspace_id: workspaceId,
          kind: row.kind,
          schema_version: 1,
          key: row.path,
          path: row.path,
          title: null,
          ownership: "ui",
          meta: JSON.stringify({}),
          version: 1,
          body: JSON.stringify(row.body ?? {}),
          updated_at: new Date(),
        })) as never,
      )
      .execute();
  }
}

const event = (path: string): Row => ({
  kind: "event",
  path,
  body: { payload: { type: "object", properties: {} } },
});

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const created = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@move.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: created.body.id,
    roleId: roles.tenant_admin,
  });
  alice = await t.signIn("alice@move.example", PASSWORD);
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("what stops a move", () => {
  test("a move of more than 500 changes is refused with the number it needs", async () => {
    const id = await workspace();
    await put(
      id,
      Array.from({ length: 501 }, (_, at) => event(`big/e${at}`)),
    );
    const review = await alice.get(`${ws(id)}/move-effects/big?to=large`);
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    expect(review.body.changes).toBe(501);
    expect(review.body.problem).toContain("501");
    const moved = await alice.post(`${ws(id)}/drafts/batch`, {
      move: { from: "big", to: "large" },
    });
    expect(moved.status).toBe(413);
    expect((await alice.get(`${ws(id)}/drafts`)).body.items).toEqual([]);
  });

  test("a resource at a new path, or a draft that deletes one in the folder, stops it", async () => {
    const id = await workspace();
    await put(id, [event("lab/a"), event("lab/b"), event("clinic/a"), event("lab")]);
    const review = (await alice.get(`${ws(id)}/move-effects/lab?to=clinic`)) as Any;
    expect(review.body.blocked).toContainEqual(expect.objectContaining({ path: "clinic/a" }));
    expect(review.body.problem).not.toBeNull();
    // What is beside the folder, at its own path, is not in it.
    expect(review.body.beside).toContainEqual({ kind: "event", path: "lab", title: null });
    const moved = await alice.post(`${ws(id)}/drafts/batch`, {
      move: { from: "lab", to: "clinic" },
    });
    expect(moved.status).toBe(409);

    await t.db
      .insertInto("resource_draft")
      .values({
        tenant_id: tenant,
        workspace_id: id,
        key: "lab/b",
        title: null,
        path: "lab/b",
        kind: "event",
        schema_version: 1,
        body: JSON.stringify({}),
        deleted: true,
        updated_by_type: "member",
        updated_by_id: null,
      } as never)
      .execute();
    const after = (await alice.get(`${ws(id)}/move-effects/lab?to=surgery`)) as Any;
    expect(after.body.blocked).toContainEqual(expect.objectContaining({ path: "lab/b" }));
  });
});

test("deleting one draft of a move deletes the whole move", async () => {
  const id = await workspace();
  await put(id, [event("ward/a"), event("ward/b"), event("ward/c")]);
  const moved = await alice.post(`${ws(id)}/drafts/batch`, { move: { from: "ward", to: "rooms" } });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  const drafts = (await alice.get(`${ws(id)}/drafts`)).body.items as Any[];
  expect(drafts.map((one) => one.path).sort()).toEqual(["rooms/a", "rooms/b", "rooms/c"]);
  const gone = await alice.delete(`${ws(id)}/drafts/rooms/b`);
  expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
  expect((await alice.get(`${ws(id)}/drafts`)).body.items).toEqual([]);
});

test("a page's front matter and directives name the new paths; its prose is left as it is", () => {
  const moved = new Map([
    ["billing/chase", "accounts/chase"],
    ["billing/chase-unpaid", "accounts/chase-unpaid"],
  ]);
  const source = [
    "---",
    "about:",
    "  - table: invoices",
    "  - flow: billing/chase-unpaid",
    "---",
    "Run :run[it]{flow=billing/chase} when billing/chase is late.",
  ].join("\n");
  const named = pageNames(source, moved);
  expect(named.source).toBe(
    [
      "---",
      "about:",
      "  - table: invoices",
      "  - flow: accounts/chase-unpaid",
      "---",
      "Run :run[it]{flow=accounts/chase} when billing/chase is late.",
    ].join("\n"),
  );
  expect(named.places).toHaveLength(2);
});
