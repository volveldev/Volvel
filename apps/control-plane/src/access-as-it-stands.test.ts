import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

// What was taken away by `PUT` and `DELETE resources` stays taken away in every version that is
// made from what the workspace runs. Asked with a request that needs the permission.
const PASSWORD = "a-good-long-password";
const WIDE = ["resource:read", "run:read"];
const NARROW = ["resource:read"];
const OWNERS = ["ui", "code"] as const;
type Owner = (typeof OWNERS)[number];

let t: TestApp;
let tenant: string;
let alice: Client;
let made = 0;
const people: Record<string, Client> = {};

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;
const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;
const ok = (answer: { status: number; body: Any }): Any => {
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body;
};
const manifest = (
  ownership: Owner,
  kind: string,
  path: string,
  body: Record<string, unknown>,
): BundleManifest => ({ kind, schemaVersion: 1, path, ownership, body });

function bundle(manifests: BundleManifest[], formatVersion: 1 | 4 = 4): Bundle {
  const unsigned = {
    formatVersion,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
    ...(formatVersion === 4 ? { assets: [] } : {}),
  };
  return { ...unsigned, digest: bundleDigest(unsigned) } as Bundle;
}
const role = (name: string, permissions: string[]) => ({ name, permissions });
const member = (name: string) => ({ type: "member", email: `${name}@stands.example` });
const team = { type: "group", key: "team" };

/** The repository's access, each part for another person. */
const repository = (owner: Owner) => [
  manifest(owner, "variable", "tier", { default: "1" }),
  manifest(owner, "role", "roles/narrowed", role("narrowed", WIDE)),
  manifest(owner, "role", "roles/kept", role("kept", WIDE)),
  manifest(owner, "role", "roles/deleted", role("deleted", WIDE)),
  manifest(owner, "role", "roles/small", role("small", NARROW)),
  manifest(owner, "binding", "bindings/one", { role: "narrowed", principal: member("one") }),
  manifest(owner, "binding", "bindings/two", { role: "kept", principal: member("two") }),
  manifest(owner, "binding", "bindings/three", { role: "deleted", principal: member("three") }),
  manifest(owner, "binding", "bindings/four", { role: "kept", principal: team }),
  manifest(owner, "binding", "bindings/five", { role: "kept", principal: member("five") }),
];

async function deploy(id: string, manifests: BundleManifest[], formatVersion?: 1 | 4) {
  const { id: bundleId } = ok(
    await alice.post(`${ws(id)}/bundles`, bundle(manifests, formatVersion)),
  );
  return ok(await alice.post(`${ws(id)}/deployments`, { bundleId }));
}
async function workspace(owner: Owner) {
  made += 1;
  const { id } = ok(
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: `w${made}`,
      name: `W ${made}`,
      type: "dev",
    }),
  );
  await deploy(id, repository(owner));
  expect(await whoCan(id)).toEqual(["one", "two", "three", "four", "five"]);
  return id as string;
}
/** A role narrowed, a binding removed, a role deleted, a group given a smaller role. */
async function takeAway(id: string, owner: Owner) {
  const put = async (kind: string, path: string, body: object) =>
    ok(
      await alice.put(`${ws(id)}/resources/${path}`, {
        kind,
        schemaVersion: 1,
        ownership: owner,
        body,
      }),
    );
  await put("role", "roles/narrowed", role("narrowed", NARROW));
  ok(await alice.delete(`${ws(id)}/resources/bindings/two`));
  ok(await alice.delete(`${ws(id)}/resources/bindings/three`));
  ok(await alice.delete(`${ws(id)}/resources/roles/deleted`));
  await put("binding", "bindings/four", { role: "small", principal: team });
  expect(await whoCan(id)).toEqual(["five"]);
}
async function whoCan(id: string) {
  const can: string[] = [];
  for (const [name, client] of Object.entries(people)) {
    if ((await client.get(`${ws(id)}/runs`)).status === 200) can.push(name);
  }
  return can;
}
const draft = (id: string, kind: string, path: string, body: object, extra: object = {}) =>
  alice.put(`${ws(id)}/drafts/${path}`, { kind, schemaVersion: 1, body, ...extra }).then(ok);
async function clone(id: string) {
  const slug = `copy-${made}`;
  const asked = ok(await alice.post(`${ws(id)}/clones`, { slug, name: slug }));
  await expect
    .poll(
      async () => {
        const { status, error } = ok(
          await alice.get(`/tenants/${tenant}/workspace-clones/${asked.id}`),
        );
        return status === "failed" ? error : status;
      },
      { timeout: 20_000 },
    )
    .toBe("succeeded");
  return asked.workspaceId as string;
}
const digestOf = async (id: string) =>
  (
    await t.db
      .selectFrom("workspace")
      .innerJoin("bundle", "bundle.id", "workspace.active_bundle_id")
      .select("bundle.digest")
      .where("workspace.id", "=", id)
      .executeTakeFirstOrThrow()
  ).digest;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  const { id: admin } = await t.db
    .selectFrom("role")
    .select("id")
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  tenant = ok(await t.admin.post("/tenants", { slug: "stands", name: "Stands" })).id;
  ok(await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: admin }));
  const join = async (name: string) =>
    ok(
      await t.admin.post(`/tenants/${tenant}/members`, {
        email: `${name}@stands.example`,
        name,
        password: PASSWORD,
      }),
    ).id as string;
  const principalId = await join("alice");
  ok(
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId,
      roleId: admin,
    }),
  );
  alice = await t.signIn("alice@stands.example", PASSWORD);
  const group = ok(await alice.post(`/tenants/${tenant}/groups`, { name: "Team" }));
  for (const name of ["one", "two", "three", "four", "five"]) {
    const id = await join(name);
    if (name === "four") ok(await alice.put(`/tenants/${tenant}/groups/${group.id}/members/${id}`));
    people[name] = await t.signIn(`${name}@stands.example`, PASSWORD);
  }
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe.each(OWNERS)("access taken away through the API, of resources of %s", (owner) => {
  test("is not in a clone, nor given back by what is deployed in the clone later", async () => {
    const id = await workspace(owner);
    await takeAway(id, owner);
    const copy = await clone(id);
    expect(await whoCan(copy)).toEqual(["five"]);
    await draft(copy, "variable", "later", { default: "x" });
    ok(await alice.post(`${ws(copy)}/changes/deploy`, { paths: ["later"] }));
    expect(await whoCan(copy)).toEqual(["five"]);
  });

  test("is not given back by a deploy of a draft of something else, and its preview says so", async () => {
    const id = await workspace(owner);
    await takeAway(id, owner);
    await draft(id, "variable", "later", { default: "x" });
    const preview = ok(await alice.get(`${ws(id)}/changes/preview?paths=later`));
    const changes = [{ change: "created", kind: "variable", path: "later" }];
    expect(preview.summary.changes).toEqual(changes);
    const done = ok(await alice.post(`${ws(id)}/changes/deploy`, { paths: ["later"] }));
    expect(done.summary.changes).toEqual(changes);
    expect(await whoCan(id)).toEqual(["five"]);
  });
});

describe("a deploy of code alone", () => {
  const code = [manifest("code", "variable", "from-code", { default: "1" })];

  test("does not give back a binding that was removed through the API", async () => {
    const id = await workspace("ui");
    ok(await alice.delete(`${ws(id)}/resources/bindings/two`));
    await deploy(id, code, 1);
    expect(await whoCan(id)).toEqual(["one", "three", "four", "five"]);
  });

  test("keeps a role that was changed through the API, and is not refused for it", async () => {
    const id = await workspace("ui");
    await takeAway(id, "ui");
    await deploy(id, code, 1);
    expect(await whoCan(id)).toEqual(["five"]);
  });
});

describe("a deploy of the repository to a clone, after access changed through the API in its original", () => {
  const answerOf = async (at: string, manifests: BundleManifest[]) => {
    const { id: bundleId } = ok(await alice.post(`${ws(at)}/bundles`, bundle(manifests)));
    const { status, body } = await alice.post(`${ws(at)}/deployments`, { bundleId });
    return status === 201
      ? "deployed"
      : [body.code, ...body.errors.map((one: Any) => `${one.path}: ${one.message}`).sort()];
  };

  test("asks about what was changed, as in the original, and about nothing else", async () => {
    const id = await workspace("ui");
    await takeAway(id, "ui");
    const copy = await clone(id);
    const original = await answerOf(id, repository("ui"));
    expect(original).toEqual([
      "console_changed",
      expect.stringMatching(/^bindings\/four: changed in the console/),
      expect.stringMatching(/^roles\/narrowed: changed in the console/),
    ]);
    const inCopy = await answerOf(copy, repository("ui"));
    expect(inCopy).toEqual(original);
    expect(await whoCan(copy)).toEqual(["five"]);
  });

  test("asks the same where the clone was promoted to, and after a rollback in the clone", async () => {
    const id = await workspace("ui");
    await takeAway(id, "ui");
    const copy = await clone(id);
    const first = ok(await alice.get(`${ws(copy)}/deployments`)).items[0].bundleId;
    const next = ok(
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: `next-${made}`,
        name: "Next",
        type: "dev",
      }),
    ).id;
    ok(await alice.patch(ws(copy), { linkedWorkspaceId: next }));
    ok(await alice.post(`${ws(copy)}/promotions`, {}));
    await draft(copy, "variable", "later", { default: "x" });
    ok(await alice.post(`${ws(copy)}/changes/deploy`, { paths: ["later"] }));
    ok(await alice.post(`${ws(copy)}/deployments`, { bundleId: first, force: true }));
    const original = await answerOf(id, repository("ui"));
    expect(original[0]).toBe("console_changed");
    expect.soft(await answerOf(next, repository("ui"))).toEqual(original);
    expect.soft(await answerOf(copy, repository("ui"))).toEqual(original);
  });

  test("does what it does in the original with a role that was only removed", async () => {
    const id = await workspace("ui");
    ok(await alice.delete(`${ws(id)}/resources/bindings/three`));
    ok(await alice.delete(`${ws(id)}/resources/roles/deleted`));
    const copy = await clone(id);
    const said = [await answerOf(id, repository("ui")), await answerOf(copy, repository("ui"))];
    expect(said[1]).toEqual(said[0]);
    expect(await whoCan(copy)).toEqual(await whoCan(id));
  });
});

test("a clone of a workspace whose access is as deployed runs the same version", async () => {
  const id = await workspace("ui");
  expect(await digestOf(await clone(id))).toBe(await digestOf(id));
});

test("a clone takes no draft: not one that takes access away, nor one that gives it", async () => {
  const id = await workspace("ui");
  await draft(id, "role", "roles/narrowed", role("narrowed", NARROW));
  await draft(
    id,
    "binding",
    "bindings/two",
    { role: "kept", principal: member("two") },
    {
      deleted: true,
    },
  );
  expect(await whoCan(await clone(id))).toEqual(["one", "two", "three", "four", "five"]);
});

test("a clone copies a binding to a table that no version carries", async () => {
  const id = await workspace("ui");
  ok(
    await alice.put(`${ws(id)}/resources/notes`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: { columns: { title: { type: "text" } } },
    }),
  );
  ok(
    await alice.put(`${ws(id)}/resources/bindings/five`, {
      kind: "binding",
      schemaVersion: 1,
      ownership: "ui",
      body: { role: "kept", principal: member("five"), resource: "notes" },
    }),
  );
  const copy = await clone(id);
  expect(ok(await alice.get(`${ws(copy)}/resources/bindings/five`)).body.resource).toBe("notes");
  expect(await whoCan(copy)).toEqual(["one", "two", "three", "four"]);
});

test("the preview of a promotion names the access it gives back in its target", async () => {
  const target = await workspace("ui");
  const source = await workspace("ui");
  ok(await alice.patch(`${ws(source)}`, { linkedWorkspaceId: target }));
  await takeAway(target, "ui");
  const preview = ok(await alice.get(`${ws(source)}/promotion-preview`));
  const names = (summary: Any) =>
    summary.changes.map((one: Any) => `${one.change} ${one.path}`).sort();
  const back = [
    "created bindings/three",
    "created bindings/two",
    "created roles/deleted",
    "updated bindings/four",
    "updated roles/narrowed",
  ];
  expect(names(preview.summary)).toEqual(back);
  expect(names(ok(await alice.post(`${ws(source)}/promotions`, {})).summary)).toEqual(back);
});
