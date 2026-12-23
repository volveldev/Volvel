import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { expect } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A workspace with tables and queries of a test's own, and dashboards of one widget over them read
 * as `widget-data` gives it to a reader: for tests of what a widget is told.
 */

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

const PASSWORD = "a-good-long-password";

export const manifest = (
  kind: string,
  path: string,
  body: Record<string, unknown>,
): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

export interface Boards {
  t: TestApp;
  alice: Client;
  /** The workspace's address. */
  ws: string;
  board(...on: BoardOf): Promise<(query?: Record<string, string>) => Promise<Any>>;
}
type BoardOf = [source: object, more?: object, over?: object, filters?: object[]];

/** Starts an app with one tenant, its admin alice, and a dev workspace the manifests are deployed to. */
export async function startBoards(manifests: BundleManifest[]): Promise<Boards> {
  const t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const tenant = (await t.admin.post("/tenants", { slug: "acme", name: "acme" })).body.id as string;
  await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  const alice = await t.signIn("alice@acme.example", PASSWORD);
  const dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;

  const ws = `/tenants/${tenant}/workspaces/${dev}`;
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const bundle: Bundle = { ...unsigned, digest: bundleDigest(unsigned) };
  const uploaded = await alice.post(`${ws}/bundles`, bundle);
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await alice.post(`${ws}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

  /** Each board the tests read, by what is on it: a member keeps only so many. */
  const boards = new Map<string, ReturnType<typeof makeBoard>>();
  /** A dashboard of one widget over a source, and a way to read it as a zone's reader. */
  function board(...on: BoardOf) {
    const key = JSON.stringify(on);
    const made = boards.get(key) ?? makeBoard(...on);
    boards.set(key, made);
    return made;
  }
  async function makeBoard(
    source: object,
    more: object = {},
    over: object = {},
    filters: object[] = [],
  ) {
    const made = await alice.post(`${ws}/dashboards`, { title: `Board ${boards.size}` });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const saved = await alice.put(`${ws}/dashboards/${made.body.id}`, {
      body: {
        widgets: [
          ...(filters.length > 0
            ? [
                {
                  id: "f",
                  type: "core/filter",
                  at: { x: 0, y: 9, w: 12, h: 2 },
                  config: { filters },
                },
              ]
            : []),
          {
            id: "w",
            type: "core/table",
            at: { x: 0, y: 0, w: 12, h: 6 },
            data: { rows: { source, ...more } },
            ...over,
          },
        ],
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    return async (query: Record<string, string> = {}): Promise<Any> => {
      const read = (await alice.get(
        `${ws}/widget-data?${new URLSearchParams({ of: "dashboard", path: made.body.id, widget: "w", ...query })}`,
      )) as Any;
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return Object.values(read.body.inputs)[0];
    };
  }

  return { t, alice, ws, board };
}
