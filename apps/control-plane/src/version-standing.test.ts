import { newId, sql } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mutate } from "./kernel/audit.js";
import { deployConsoleManaged, whatRuns } from "./kernel/authoring.js";
import { setBasis } from "./kernel/execution/basis.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let alice: Client;
let made = 0;

const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;
const variable = (path: string, value: string): BundleManifest => ({
  kind: "variable",
  schemaVersion: 1,
  path,
  ownership: "ui",
  body: { default: value },
});
/** A bundle as the CLI builds it from a repository whose resources are files. */
function bundleOf(manifests: BundleManifest[]): Bundle {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
    assets: [],
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}
async function workspace(linkedWorkspaceId?: string, type = "dev"): Promise<string> {
  made += 1;
  const created = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `standing-${made}`,
    name: `Standing ${made}`,
    type,
    ...(linkedWorkspaceId ? { linkedWorkspaceId } : {}),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}
/** What `volvel deploy` does: upload the bundle, then deploy it. */
async function deploy(
  id: string,
  manifests: BundleManifest[],
  extra: Record<string, unknown> = {},
) {
  const uploaded = await alice.post(`${ws(id)}/bundles`, bundleOf(manifests));
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  return alice.post(`${ws(id)}/deployments`, { bundleId: uploaded.body.id, ...extra });
}
/** A change made in the console: saved as a draft and deployed. */
async function editInConsole(id: string, path: string, value: string) {
  const seen = await alice.get(`${ws(id)}/drafts/${path}`);
  const saved = await alice.put(`${ws(id)}/drafts/${path}`, {
    kind: "variable",
    schemaVersion: 1,
    body: { default: value },
    ...(seen.status === 200 ? { revision: seen.body.revision } : {}),
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: [path] });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}
const valueAt = async (id: string, path: string) =>
  ((await alice.get(`${ws(id)}/resources/${path}`)).body.body as { default: string }).default;
const basisOf = async (id: string, path: string) =>
  (
    await t.db
      .selectFrom("resource")
      .select("basis_hash")
      .where("workspace_id", "=", id)
      .where("path", "=", path)
      .executeTakeFirstOrThrow()
  ).basis_hash;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const created = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: created.body.id,
    roleId: roles.tenant_admin,
  });
  alice = await t.signIn("alice@acme.example", PASSWORD);
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

const inCode = (path: string, value: string): BundleManifest => ({
  ...variable(path, value),
  ownership: "code",
});
const running = async (id: string) =>
  (await alice.get(`${ws(id)}/deployments`)).body.items[0].bundleId as string;
const choose = (id: string, bundleId: string, extra: Record<string, unknown> = {}) =>
  alice.post(`${ws(id)}/deployments`, { bundleId, ...extra });
const ok = (answer: { status: number; body: unknown }, status = 201) =>
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);

/** What the refusal says of each resource, by path, in one word. */
type Refused = Record<string, string>;
const words = (errors: { path: string; message: string }[]): Refused =>
  Object.fromEntries(
    errors.map((one) => [
      one.path,
      `${one.message.startsWith("Volvel does not know") ? "unknown" : one.message.split(" ")[0]}, ${
        one.message.includes("would remove") ? "removed" : "replaced"
      }`,
    ]),
  );
/** What a deploy of the repository answers, its preview first: both must say the same. */
async function repository(id: string, manifests: BundleManifest[]): Promise<Refused | "deployed"> {
  const tried = await alice.post(`${ws(id)}/bundles?preview=true`, bundleOf(manifests));
  ok(tried, tried.status === 200 ? 200 : 201);
  // One person previews at most 30 times a minute, and this file asks more.
  await t.db.deleteFrom("rate_limit").where("key", "like", "preview:%").execute();
  const seen = await alice.get(`${ws(id)}/deployment-preview?bundleId=${tried.body.id}`);
  ok(seen, 200);
  const answer = await deploy(id, manifests);
  const said = answer.status === 201 ? "deployed" : words(answer.body.errors);
  const { possible, refusal } = seen.body;
  expect(possible ? "deployed" : words(refusal.errors), "the preview").toEqual(said);
  return said;
}

async function clone(from: string): Promise<string> {
  made += 1;
  const asked = await alice.post(`${ws(from)}/clones`, {
    slug: `standing-c${made}`,
    name: `Clone ${made}`,
  });
  ok(asked, 202);
  await expect
    .poll(
      async () =>
        (
          await t.db
            .selectFrom("workspace_clone")
            .select("status")
            .where("id", "=", asked.body.id)
            .executeTakeFirstOrThrow()
        ).status,
      { timeout: 20_000 },
    )
    .toBe("succeeded");
  return (
    await t.db
      .selectFrom("workspace_clone")
      .select("workspace_id")
      .where("id", "=", asked.body.id)
      .executeTakeFirstOrThrow()
  ).workspace_id;
}
const promote = async (from: string) => ok(await alice.post(`${ws(from)}/promotions`, {}));

const actor = { principal: { type: "system" as const, id: null } };
/** What a Git sync's pull does once it has read the branch. */
async function pull(id: string, manifests: BundleManifest[]) {
  const row = await t.db
    .selectFrom("workspace")
    .select("slug")
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  const workspace: WorkspaceRef = { id, tenantId: tenant, slug: row.slug };
  await mutate(t.db, actor as never, async (trx, audit) =>
    deployConsoleManaged(
      t.kernel,
      trx,
      audit,
      workspace,
      actor.principal as never,
      manifests,
      "Pulled",
      [],
      await whatRuns(trx, id),
    ),
  );
  await setBasis(t.db, id);
}
/** As a database from before versions kept this has them, brought up to date by the upgrade. */
async function fromBefore(id: string) {
  await t.db
    .updateTable("bundle")
    .set({ console_changes: null })
    .where("workspace_id", "=", id)
    .execute();
  await sql`update bundle set origin = 'upload' where workspace_id = ${id} and id in (
    select bundle_id from deployment where promoted_from_workspace_id is not null)`.execute(t.db);
  await sql`select mark_unknown_versions()`.execute(t.db);
}

const repo = (limit: string) => [inCode("tier", "a"), variable("limit", limit)];
/** `limit` is the repository's, at 1. `extra` was made in the console. */
async function inTheConsole(linked?: string): Promise<string> {
  const id = await workspace(linked);
  ok(await deploy(id, repo("1")));
  await editInConsole(id, "extra", "1");
  return id;
}

const MADE = { extra: "made, removed" };
/** Each way a version comes to be, and what of it a deploy of the repository asks about. */
const WAYS: Record<string, { make: () => Promise<string>; asks: Refused | "deployed" }> = {
  "a deploy from the CLI": {
    make: async () => {
      const id = await workspace();
      ok(await deploy(id, repo("1")));
      return id;
    },
    asks: "deployed",
  },
  "a deploy from the console": { make: () => inTheConsole(), asks: MADE },
  "a deploy of code alone, with the console's resources on it": {
    make: async () => {
      const id = await workspace();
      ok(await deploy(id, repo("1")));
      await editInConsole(id, "extra", "1");
      ok(await deploy(id, [inCode("tier", "b")]));
      return id;
    },
    asks: MADE,
  },
  "a Git sync's pull": {
    make: async () => {
      const id = await workspace();
      await pull(id, [variable("limit", "1"), variable("extra", "1")]);
      return id;
    },
    asks: "deployed",
  },
  "a Git sync's push": {
    make: async () => {
      const id = await inTheConsole();
      await setBasis(t.db, id);
      return id;
    },
    asks: "deployed",
  },
  "a promotion": {
    make: async () => {
      const next = await workspace();
      await promote(await inTheConsole(next));
      return next;
    },
    asks: MADE,
  },
  "a promotion of a promotion": {
    make: async () => {
      const last = await workspace();
      const next = await workspace(last);
      await promote(await inTheConsole(next));
      await promote(next);
      return last;
    },
    asks: MADE,
  },
  "a promotion, and its workspace is gone": {
    make: async () => {
      const next = await workspace();
      await promote(await inTheConsole(next));
      await t.db
        .updateTable("deployment")
        .set({ promoted_from_workspace_id: null })
        .where("workspace_id", "=", next)
        .execute();
      return next;
    },
    asks: MADE,
  },
  "a clone": { make: async () => clone(await inTheConsole()), asks: MADE },
  "a clone of a clone": {
    make: async () => clone(await clone(await inTheConsole())),
    asks: MADE,
  },
};

const BEFORE = ["a deploy from the CLI", "a deploy from the console", "a promotion", "a clone"];
for (const [way, { make, asks }] of Object.entries(WAYS)) {
  for (const upgraded of BEFORE.includes(way) ? [false, true] : [false]) {
    describe(`${way}${upgraded ? ", from before the upgrade" : ""}`, () => {
      const start = async () => {
        const id = await make();
        const first = await running(id);
        await editInConsole(id, "limit", "5");
        if (upgraded) await fromBefore(id);
        return { id, first, second: await running(id) };
      };
      test("deployed over by the repository", async () => {
        const id = await make();
        if (upgraded) await fromBefore(id);
        expect(await repository(id, repo("2"))).toEqual(asks);
      }, 60_000);
      test("rolled back to", async () => {
        const { id, first } = await start();
        ok(await choose(id, first, { force: true }));
        expect(await valueAt(id, "limit")).toBe("1");
        expect(await repository(id, repo("2"))).toEqual(asks);
      }, 60_000);
      test("rolled back to, and forward from without a question", async () => {
        const { id, first, second } = await start();
        ok(await choose(id, first, { force: true }));
        ok(await choose(id, second));
        expect(await valueAt(id, "limit")).toBe("5");
        expect(await repository(id, repo("2"))).toEqual({
          ...(asks === "deployed" ? {} : asks),
          limit: "changed, replaced",
        });
      }, 60_000);
    });
  }
}

describe("a version of which nothing was kept", () => {
  test("goes back and forward, and then says that Volvel does not know", async () => {
    const id = await inTheConsole();
    await editInConsole(id, "limit", "5");
    const old = await running(id);
    await editInConsole(id, "limit", "7");
    await editInConsole(id, "extra", "2");
    await fromBefore(id);
    const now = await running(id);
    ok(await choose(id, old, { force: true }));
    expect(await repository(id, repo("2"))).toEqual({
      limit: "unknown, replaced",
      extra: "unknown, removed",
    });
    ok(await choose(id, now));
    expect(await repository(id, repo("2"))).toEqual({
      limit: "changed, replaced",
      extra: "made, removed",
    });
  }, 60_000);

  test("a version that nothing says how it was made is not taken for an upload", async () => {
    // The workspace a copy came from is deleted, and the audit log has aged out.
    const from = await workspace();
    ok(await deploy(from, repo("3")));
    const { console_changes: _kept, ...row } = await t.db
      .selectFrom("bundle")
      .selectAll()
      .where("id", "=", await running(from))
      .executeTakeFirstOrThrow();
    const copy = { ...row, id: newId(), workspace_id: await workspace() };
    await t.db.insertInto("bundle").values(copy).execute();
    await t.db
      .updateTable("bundle")
      .set({ console_changes: null })
      .where("id", "=", row.id)
      .execute();
    await sql`select mark_unknown_versions()`.execute(t.db);
    const kept = async (id: string) =>
      (
        await t.db
          .selectFrom("bundle")
          .select("console_changes")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).console_changes;
    expect(await kept(copy.id)).toBeNull();
    expect(await kept(row.id)).toEqual({});
  }, 60_000);

  test("a clone from before keeps what its original still says, and is unsure of the rest", async () => {
    const id = await workspace();
    ok(await deploy(id, [...repo("1"), variable("other", "1")]));
    const copy = await clone(id);
    await t.db
      .updateTable("resource")
      .set({ basis_hash: null })
      .where("workspace_id", "=", copy)
      .execute();
    ok(await deploy(id, [...repo("1"), variable("other", "2")]));
    await sql`select mark_unknown_versions()`.execute(t.db);
    expect(await basisOf(copy, "limit")).toMatch(/^[0-9a-f]{64}$/);
    expect(await repository(copy, [...repo("2"), variable("other", "2")])).toEqual({
      other: "unknown, replaced",
    });
  }, 60_000);
});

test("two pulls, rolled back and forward: no question, and the model keeps its mark", async () => {
  const id = await workspace();
  const model = (n: number): BundleManifest => ({
    kind: "model",
    schemaVersion: 1,
    path: "daily",
    ownership: "ui",
    body: { sql: `select ${n} as n\n` },
  });
  const kept = async () =>
    (
      await t.db
        .selectFrom("resource")
        .select("meta")
        .where("workspace_id", "=", id)
        .where("path", "=", "daily")
        .executeTakeFirstOrThrow()
    ).meta.keptIn;
  await pull(id, [variable("limit", "1"), model(1)]);
  const first = await running(id);
  await pull(id, [variable("limit", "2"), model(2)]);
  const second = await running(id);
  for (const version of [first, second]) {
    ok(await choose(id, version));
    expect(await kept()).toBe("repository");
  }
}, 60_000);

describe("an instance of the version before, that still runs during the upgrade", () => {
  /** It writes versions without the column, and leaves its default: `upload`. */
  const asItWrites = (id: string, bundleId: string) =>
    t.db
      .updateTable("bundle")
      .set({ console_changes: null, origin: "upload" })
      .where("workspace_id", "=", id)
      .where("id", "=", bundleId)
      .execute();

  test("a copy it made is not known, so the deploy after it asks", async () => {
    const id = await inTheConsole();
    const copy = await running(id);
    await editInConsole(id, "limit", "5");
    await editInConsole(id, "extra", "2");
    await asItWrites(id, copy);
    ok(await choose(id, copy, { force: true }));
    // `limit` is again what the repository last had, which the workspace itself says.
    expect(await repository(id, repo("2"))).toEqual({ extra: "unknown, removed" });
    expect(await valueAt(id, "extra")).toBe("1");
  }, 60_000);

  test("a version uploaded to it takes nothing of the console's without a question", async () => {
    const id = await inTheConsole();
    const uploaded = await alice.post(`${ws(id)}/bundles`, bundleOf(repo("2")));
    ok(uploaded);
    await asItWrites(id, uploaded.body.id);
    const refused = await choose(id, uploaded.body.id);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(words(refused.body.errors)).toEqual(MADE);
    expect(await valueAt(id, "extra")).toBe("1");
  }, 60_000);
});

test("what a version keeps has no value in it, and no answer shows it", async () => {
  const id = await inTheConsole();
  await editInConsole(id, "limit", "a-value-to-find");
  const version = await running(id);
  await editInConsole(id, "limit", "5");
  const { console_changes } = await t.db
    .selectFrom("bundle")
    .select("console_changes")
    .where("id", "=", version)
    .executeTakeFirstOrThrow();
  expect(Object.keys(console_changes ?? {})).toHaveLength(2);
  expect(JSON.stringify(console_changes)).not.toContain("a-value-to-find");
  for (const path of ["bundles", `bundles/${version}`, "deployments"]) {
    const answer = await alice.get(`${ws(id)}/${path}`);
    expect(JSON.stringify(answer.body), path).not.toMatch(/console_?changes|"basis"/i);
  }
});

// Last: it takes the column away from the first instance, whose exports are then an older one's.
describe("a tenant exported and imported", () => {
  const passphrase = "correct horse battery staple";
  /** Runs `work` as Alice of a new instance that the tenant was imported into. */
  async function imported(work: () => Promise<void>) {
    const exported = await alice.post(`/tenants/${tenant}/exports`, { passphrase });
    ok(exported, 200);
    const [first, aliceThere] = [t, alice];
    const other = await startTestApp({ version: CORE_VERSION });
    try {
      const answer = await other.admin.upload(
        "/instance/tenant-imports?keepSignIns=true",
        exported.bytes,
        "application/x-tar",
        { "x-export-passphrase": passphrase },
      );
      expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
      t = other;
      alice = await other.signIn("alice@acme.example", PASSWORD);
      await work();
    } finally {
      [t, alice] = [first, aliceThere];
      await other.stop();
    }
  }

  test("what a version keeps comes along; without it, the deploy asks", async () => {
    const id = await inTheConsole();
    const first = await running(id);
    await editInConsole(id, "limit", "5");
    await editInConsole(id, "extra", "2");
    const copy = await clone(id);
    await imported(async () => {
      ok(await choose(id, first, { force: true }));
      expect(await repository(id, repo("2"))).toEqual(MADE);
    });

    await t.db
      .updateTable("resource")
      .set({ basis_hash: null })
      .where("workspace_id", "=", copy)
      .execute();
    await sql`alter table bundle drop column console_changes`.execute(t.db);
    await imported(async () => {
      ok(await choose(id, first, { force: true }));
      expect(await repository(id, repo("2"))).toEqual({ extra: "unknown, removed" });
      expect(await repository(copy, repo("2"))).toEqual({
        limit: "unknown, replaced",
        extra: "unknown, removed",
      });
      expect(await valueAt(copy, "extra")).toBe("2");
    });
  }, 120_000);
});
