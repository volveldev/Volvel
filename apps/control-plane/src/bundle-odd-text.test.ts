import { newId } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/**
 * A null character, or half of a character, in a text of a bundle (#1287). The database cannot
 * hold it, so the upload says where it is. Before, the upload took it and the deploy answered 500.
 */
const NUL = "\u0000";
const HALF = "\ud83d";
const SAID = "has a null character, or half of a character. Remove it.";

let t: TestApp;
let dev: Client;
let ws: string;

beforeAll(async () => {
  t = await startTestApp();
  const tenant = await tenantWith(t, "acme", ["alice"]);
  dev = tenant.clients.alice as Client;
  const base = `/tenants/${tenant.id}/workspaces`;
  ws = `${base}/${(await dev.post(base, { slug: "dev", name: "Dev", type: "dev" })).body.id}`;
}, 60_000);
afterAll(() => t.stop());

const variable = (path: string, title: string, body: object = {}): BundleManifest => ({
  kind: "variable",
  schemaVersion: 1,
  path,
  title,
  ownership: "code",
  body: { default: "1", ...body },
});
function bundle(manifests: BundleManifest[]): Bundle {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export {};",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

/** Stores a bundle as an upload did before it looked for such text. */
async function storedBefore(content: Bundle): Promise<string> {
  const good = await dev.post(`${ws}/bundles`, bundle([variable("a", newId())]));
  expect(good.status, JSON.stringify(good.body)).toBe(201);
  const row = await t.db
    .selectFrom("bundle")
    .selectAll()
    .where("id", "=", good.body.id)
    .executeTakeFirstOrThrow();
  const id = newId();
  const storage_key = `${row.storage_key}-${id}`;
  await t.kernel.storage.put(storage_key, JSON.stringify(content), "application/json");
  await t.db
    .insertInto("bundle")
    .values({ ...row, id, storage_key, version: row.version + 1, digest: content.digest })
    .execute();
  return id;
}

describe("a bundle with text that the database cannot hold", () => {
  test.each([
    ["a variable's title", variable("a", `a${NUL}b`), "/title"],
    ["half of a character", variable("a", `a${HALF}`), "/title"],
    ["a theme's title", { ...variable("a", `a${NUL}b`), kind: "theme", body: {} }, "/title"],
    ["a description", variable("a", "A", { description: `a${NUL}` }), "/body/description"],
    ["half, in a body", variable("a", "A", { default: HALF }), "/body/default"],
  ])("is refused when it is uploaded: %s", async (_what, manifest, place) => {
    const uploaded = await dev.post(`${ws}/bundles`, bundle([manifest]));
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(400);
    expect(uploaded.body.errors).toEqual([
      { path: `a (${manifest.kind})`, message: `${place} ${SAID}` },
    ]);
  });

  test("one stored before with such text in a body is refused by the deploy, with its place", async () => {
    const id = await storedBefore(bundle([variable("a", "A", { default: HALF })]));
    const deployed = await dev.post(`${ws}/deployments`, { bundleId: id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(400);
    expect(deployed.body.errors).toEqual([{ path: "/body/default", message: SAID }]);
  });

  test("one stored before is still deployed, and the console still deploys beside it", async () => {
    const id = await storedBefore(
      bundle([variable("a", `a${NUL}b`), variable("b", `b${HALF}`), variable("c", "😀")]),
    );
    const deployed = await dev.post(`${ws}/deployments`, { bundleId: id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const titles = async () =>
      (await t.db.selectFrom("resource").select(["path", "title"]).orderBy("path").execute()).map(
        ({ path, title }) => `${path} ${title}`,
      );
    expect(await titles()).toEqual(["a a\ufffdb", "b b\ufffd", "c 😀"]);

    const draft = { kind: "variable", schemaVersion: 1, body: { default: "2" } };
    const saved = await dev.put(`${ws}/drafts/d`, draft);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const fromConsole = await dev.post(`${ws}/changes/deploy`, {});
    expect(fromConsole.status, JSON.stringify(fromConsole.body)).toBe(201);
    expect(await titles()).toHaveLength(4);
  });
});
