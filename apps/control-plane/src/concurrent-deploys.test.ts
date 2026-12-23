import { sql } from "@volvel/db";
import { bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mutate } from "./kernel/audit.js";
import {
  prepareBundle,
  recordBundle,
  removeOldPreviews,
  storeBundle,
} from "./kernel/execution/bundles.js";
import { dropDrafts } from "./kernel/execution/deploy.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { lockWorkspace } from "./kernel/workspace-lock.js";
import type { MemoryObjectStore } from "./storage.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

/**
 * Deploys at the same time (#1076), and drafts saved while one is made (#1077): no deploy takes
 * back what another put there, and no saved work is lost.
 */

const PASSWORD = "a-good-long-password";
// biome-ignore lint/suspicious/noExplicitAny: a test reads answers of many shapes.
type Any = any;

let t: TestApp;
let tenant: string;
let prod: string;
let alice: Client;

const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;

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
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice Admin",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  prod = await production();
}, 60_000);

afterAll(async () => {
  await t.stop();
});

let made = 0;
async function production() {
  made += 1;
  const answer = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `live-${made}`,
    name: `Live ${made}`,
    type: "production",
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body.id as string;
}
async function space(linked = prod) {
  made += 1;
  const answer = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `same-${made}`,
    name: `Keys ${made}`,
    type: "dev",
    linkedWorkspaceId: linked,
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body.id as string;
}
const variable = (value: string) => ({
  kind: "variable",
  schemaVersion: 1,
  body: { default: value },
});

const save = async (id: string, path: string, body: Record<string, unknown>) => {
  const answer = await alice.put(`${ws(id)}/drafts/${path}`, body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
};
const deploy = (id: string, paths?: string[]) =>
  alice.post(`${ws(id)}/changes/deploy`, paths ? { paths } : {});
const deployed = async (id: string, paths?: string[]) => {
  const answer = await deploy(id, paths);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body;
};
const live = async (id: string) =>
  Object.fromEntries(
    (
      await t.db
        .selectFrom("resource")
        .select(["path", "body"])
        .where("workspace_id", "=", id)
        .where("path", "not like", "core/%")
        .orderBy("path")
        .execute()
    ).map((row) => [row.path, (row.body as Any).default]),
  );
const drafts = async (id: string) =>
  Object.fromEntries(
    (
      await t.db
        .selectFrom("resource_draft")
        .select(["path", "body"])
        .where("workspace_id", "=", id)
        .orderBy("path")
        .execute()
    ).map((row) => [row.path, (row.body as Any).default]),
  );
/** How many connections wait for a lock now. */
const waiting = async () =>
  Number(
    (
      await sql<{ n: string }>`select count(*) as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`.execute(t.db)
    ).rows[0]?.n,
  );
/** Holds the workspace's row while `work` runs, so that requests meet at the same point each time. */
async function holding(id: string, how: "update" | "share", work: () => Promise<void>) {
  await t.db.transaction().execute(async (trx) => {
    const row = trx.selectFrom("workspace").select("id").where("id", "=", id);
    await (how === "update" ? row.forUpdate() : row.forShare()).execute();
    await work();
  });
}
const waits = (n: number) =>
  expect.poll(waiting, { timeout: 15_000, interval: 25 }).toBeGreaterThanOrEqual(n);
const uploaded = async (id: string, value: string) => {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [{ ...variable(value), path: "code", ownership: "code" as const }],
    code: "",
    assets: [],
  };
  const answer = await alice.post(`${ws(id)}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body.id as string;
};

/** The bundles' texts in the object store. */
const texts = (id: string) =>
  [...(t.app.kernel.storage as MemoryObjectStore).objects.keys()]
    .filter((key) => key.startsWith(`bundles/${tenant}/${id}/`))
    .sort();

describe("two deploys at the same time", () => {
  test("of different drafts both take effect", async () => {
    const id = await space();
    await save(id, "base", variable("0"));
    await deployed(id);
    await save(id, "one", variable("1"));
    await save(id, "two", variable("2"));
    let both: ReturnType<typeof deploy>[] = [];
    await holding(id, "update", async () => {
      both = [deploy(id, ["one"]), deploy(id, ["two"])];
      await waits(2);
    });
    expect((await Promise.all(both)).map((one) => one.status)).toEqual([201, 201]);
    expect(await live(id)).toEqual({ base: "0", one: "1", two: "2" });
    expect(await drafts(id)).toEqual({});
  });

  test("of the same draft deploy it once, and the second says there is nothing left", async () => {
    const id = await space();
    await save(id, "one", variable("1"));
    let both: ReturnType<typeof deploy>[] = [];
    await holding(id, "update", async () => {
      both = [deploy(id), deploy(id)];
      await waits(2);
    });
    const answers = await Promise.all(both);
    expect(answers.map((one) => one.status).sort()).toEqual([201, 409]);
    expect(answers.find((one) => one.status === 409)?.body.code).toBe("nothing_to_deploy");
    expect(await live(id)).toEqual({ one: "1" });
  });

  test("a deploy of the repository keeps what the console deploys meanwhile", async () => {
    const id = await space();
    await alice.post(`${ws(id)}/deployments`, { bundleId: await uploaded(id, "1") });
    await save(id, "base", variable("0"));
    await deployed(id);
    const next = await uploaded(id, "2");
    await save(id, "one", variable("1"));
    let both: ReturnType<typeof deploy>[] = [];
    await holding(id, "update", async () => {
      both = [deploy(id)];
      await waits(1);
      both.push(alice.post(`${ws(id)}/deployments`, { bundleId: next }));
      await waits(2);
    });
    const answers = await Promise.all(both);
    expect(answers.map((one) => one.status)).toEqual([201, 201]);
    expect(await live(id)).toEqual({ base: "0", code: "2", one: "1" });
  });

  test("the first console resource is kept by a deploy of the repository at the same time", async () => {
    const id = await space();
    await alice.post(`${ws(id)}/deployments`, { bundleId: await uploaded(id, "1") });
    const next = await uploaded(id, "2");
    await save(id, "one", variable("1"));
    let both: ReturnType<typeof deploy>[] = [];
    await holding(id, "update", async () => {
      both = [deploy(id)];
      await waits(1);
      both.push(alice.post(`${ws(id)}/deployments`, { bundleId: next }));
      await waits(2);
    });
    expect((await Promise.all(both)).map((one) => one.status)).toEqual([201, 201]);
    expect(await live(id)).toEqual({ code: "2", one: "1" });
  });

  test("a deploy beside a roll back starts from the version that was put back", async () => {
    const id = await space();
    await save(id, "base", variable("0"));
    const first = await deployed(id);
    await save(id, "base", variable("later"));
    await deployed(id);
    await save(id, "one", variable("1"));
    let both: ReturnType<typeof deploy>[] = [];
    await holding(id, "update", async () => {
      both = [alice.post(`${ws(id)}/deployments`, { bundleId: first.bundleId })];
      await waits(1);
      both.push(deploy(id));
      await waits(2);
    });
    expect((await Promise.all(both)).map((one) => one.status)).toEqual([201, 201]);
    expect(await live(id)).toEqual({ base: "0", one: "1" });
  });

  test("a version promoted again beside a roll back of the workspace that runs it", async () => {
    const target = await production();
    const from = await space(target);
    const promote = async () => {
      const answer = await alice.post(`${ws(from)}/promotions`, {});
      expect(answer.status, JSON.stringify(answer.body)).toBe(201);
      return answer.body.bundleId as string;
    };
    await save(from, "limit", variable("1"));
    await deployed(from);
    const first = await promote();
    await save(from, "limit", variable("2"));
    await deployed(from);
    await promote();

    // The roll back comes first. It writes on the version it replaces, the one that is promoted.
    const asked: Promise<Any>[] = [];
    await holding(target, "update", async () => {
      asked.push(alice.post(`${ws(target)}/deployments`, { bundleId: first, force: true }));
      await waits(1);
      asked.push(alice.post(`${ws(from)}/promotions`, {}));
      await waits(2);
    });
    const answers = await Promise.all(asked);
    expect(answers.map((answer) => answer.status)).toEqual([201, 201]);
    expect(await live(target)).toEqual({ limit: "2" });
  });

  test("a bundle that was made again leaves no text that nothing names", async () => {
    const id = await space();
    await save(id, "base", variable("0"));
    await deployed(id);
    await save(id, "one", variable("1"));
    await save(id, "two", variable("2"));
    let both: ReturnType<typeof deploy>[] = [];
    await holding(id, "update", async () => {
      both = [deploy(id, ["one"]), deploy(id, ["two"])];
      await waits(2);
    });
    expect((await Promise.all(both)).map((one) => one.status)).toEqual([201, 201]);
    const named = await t.db
      .selectFrom("bundle")
      .select("storage_key")
      .where("workspace_id", "=", id)
      .execute();
    expect(texts(id)).toEqual(named.map((row) => row.storage_key).sort());
  });
});

describe("a bundle that the workspace had as an old preview", () => {
  const unsigned = (value: string) => ({
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [variable(value)].map((one) => ({ ...one, path: "one", ownership: "ui" as const })),
    code: "",
    assets: [],
  });
  const previewed = async (id: string) => {
    const bundle = { ...unsigned(id), digest: bundleDigest(unsigned(id)) };
    const workspace = (await t.db
      .selectFrom("workspace")
      .select(["id", "tenant_id as tenantId", "slug", "type"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow()) as unknown as WorkspaceRef;
    const principal = { type: "system" as const, id: null } as never;
    const inOne = <T>(work: Parameters<typeof mutate<T>>[2]) =>
      mutate<T>(t.db, { principal } as never, work);
    const preview = await inOne((trx, audit) =>
      storeBundle(t.kernel, trx, audit, workspace, principal, bundle, "preview"),
    );
    return { bundle, workspace, principal, inOne, preview: preview.bundle };
  };

  test("swept after the bundle was prepared, its text is kept again", async () => {
    const id = await space();
    const { bundle, workspace, principal, inOne, preview } = await previewed(id);
    const recorded = await inOne(async (trx, audit) => {
      const prepared = await prepareBundle(t.kernel, trx, workspace, bundle, "compose");
      expect(await removeOldPreviews(t.kernel, 0)).toBeGreaterThanOrEqual(1);
      return await recordBundle(t.kernel, trx, audit, workspace, principal, prepared);
    });
    expect([recorded.created, recorded.bundle.id === preview.id]).toEqual([true, false]);
    expect(texts(id)).toEqual([recorded.bundle.storage_key]);
  });

  test("deployed while the sweep runs, it keeps its row and its text", async () => {
    const id = await space();
    const { bundle, workspace, principal, inOne, preview } = await previewed(id);
    let sweep: ReturnType<typeof removeOldPreviews> | undefined;
    await inOne(async (trx, audit) => {
      await storeBundle(t.kernel, trx, audit, workspace, principal, bundle, "compose");
      // It lists the bundle as the preview it still is for everyone else, and waits for it.
      sweep = removeOldPreviews(t.kernel, 0);
      await waits(1);
    });
    await sweep;
    expect(texts(id)).toEqual([preview.storage_key]);
    const row = await t.db
      .selectFrom("bundle")
      .select("origin")
      .where("id", "=", preview.id)
      .executeTakeFirst();
    expect(row?.origin).toBe("compose");
  });
});

describe("a draft changed while a deploy is made", () => {
  // Held in share mode, the workspace lets a save pass and makes a deploy wait.
  test("saved again, it stays a draft, and the version composed is deployed", async () => {
    const id = await space();
    const first = await save(id, "one", variable("1"));
    let going: ReturnType<typeof deploy> | undefined;
    await holding(id, "share", async () => {
      going = deploy(id);
      await waits(1);
      await save(id, "one", { ...variable("newer"), revision: first.revision });
    });
    expect((await going)?.status).toBe(201);
    expect([await live(id), await drafts(id)]).toEqual([{ one: "1" }, { one: "newer" }]);
    await deployed(id);
    expect(await live(id)).toEqual({ one: "newer" });
  });

  test("deleted, it is not deployed", async () => {
    const id = await space();
    await save(id, "one", variable("1"));
    await save(id, "two", variable("2"));
    let going: ReturnType<typeof deploy> | undefined;
    await holding(id, "share", async () => {
      going = deploy(id);
      await waits(1);
      expect((await alice.delete(`${ws(id)}/drafts/two`)).status).toBe(204);
    });
    expect((await going)?.status).toBe(201);
    expect([await live(id), await drafts(id)]).toEqual([{ one: "1" }, {}]);
  });

  test("a draft made meanwhile stays a draft", async () => {
    const id = await space();
    await save(id, "one", variable("1"));
    let going: ReturnType<typeof deploy> | undefined;
    await holding(id, "share", async () => {
      going = deploy(id);
      await waits(1);
      await save(id, "two", variable("2"));
    });
    expect((await going)?.status).toBe(201);
    expect([await live(id), await drafts(id)]).toEqual([{ one: "1" }, { two: "2" }]);
  });

  test("the next save of a draft and the start of a run do not wait for a deploy that applies", async () => {
    const id = await space();
    await save(id, "job", {
      kind: "script",
      schemaVersion: 1,
      body: {
        description: "Written in the console.",
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: [], secrets: [], variables: [] },
        source: {
          language: "typescript",
          code: 'import { defineScript } from "@volvel/sdk";\nexport default defineScript({ async run() { return {}; } });\n',
        },
      },
    });
    await deployed(id);
    const first = await save(id, "one", variable("1"));
    // As a deploy has it while it applies what it composed.
    await t.db.transaction().execute(async (trx) => {
      await lockWorkspace(trx, id);
      const answers = await Promise.all([
        alice.put(`${ws(id)}/drafts/one`, { ...variable("2"), revision: first.revision }),
        alice.post(`${ws(id)}/runs`, { script: "job", input: {} }),
        alice.get(`${ws(id)}/resources`),
      ]);
      expect(answers.map((one) => one.status)).toEqual([200, 201, 200]);
    });
    expect(await drafts(id)).toEqual({ one: "2" });
  }, 20_000);

  test("a save that another one overtook does not hold the draft that a deploy takes", async () => {
    const id = await space();
    const { revision } = await save(id, "one", variable("1"));
    let late: Promise<Any> | undefined;
    const overtaking = await t.db.startTransaction().execute();
    const deploying = await t.db.startTransaction().execute();
    try {
      // Another save of the same draft, for which the late one waits.
      await overtaking
        .updateTable("resource_draft")
        .set({ revision: revision + 1 })
        .where("workspace_id", "=", id)
        .where("path", "=", "one")
        .execute();
      late = alice.put(`${ws(id)}/drafts/one`, { ...variable("2"), revision });
      await waits(1);
      await lockWorkspace(deploying, id);
      await overtaking.commit().execute();
      // Now it waits for the deploy, which takes the draft at its new revision.
      await expect
        .poll(async () => {
          const { rows } = await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query like '%"workspace"%for share%'`.execute(t.db);
          return rows[0]?.n;
        })
        .toBe(1);
      await dropDrafts(deploying, id, [{ key: "one", revision: revision + 1 }]);
      await deploying.commit().execute();
    } finally {
      for (const one of [overtaking, deploying]) {
        if (!one.isCommitted) await one.rollback().execute();
      }
    }
    const answer = await late;
    expect([answer.status, answer.body.code]).toEqual([409, "draft_changed"]);
    expect(await drafts(id)).toEqual({});
  }, 20_000);

  test("the workspace is free while a deploy is composed: a save does not wait", async () => {
    const id = await space();
    await save(id, "one", variable("1"));
    const put = t.app.kernel.storage.put;
    let saved: number | undefined;
    t.app.kernel.storage.put = async (...given) => {
      t.app.kernel.storage.put = put;
      saved = (await alice.put(`${ws(id)}/drafts/two`, variable("2"))).status;
      return await put.apply(t.app.kernel.storage, given);
    };
    try {
      await deployed(id, ["one"]);
    } finally {
      t.app.kernel.storage.put = put;
    }
    expect(saved).toBe(200);
  }, 20_000);
});

test("many deploys and saves at once lose nothing, and none waits for another in a circle", async () => {
  const id = await space();
  const paths = Array.from({ length: 6 }, (_, n) => `v${n}`);
  for (const path of paths) await save(id, path, variable("0"));
  await deployed(id);
  const last: Record<string, string> = {};
  const answers: string[] = [];
  const person = async (path: string, n: number) => {
    for (let round = 1; round <= 5; round += 1) {
      const draft = await alice.get(`${ws(id)}/drafts/${path}`);
      const answer = await alice.put(`${ws(id)}/drafts/${path}`, {
        ...variable(`${round}`),
        ...(draft.status === 200 ? { revision: draft.body.revision } : {}),
      });
      // Its draft was deployed between the two: it is said, and what was typed is still theirs.
      if (answer.status === 200) last[path] = `${round}`;
      else expect([answer.status, answer.body.code]).toEqual([409, "draft_changed"]);
      const done = await deploy(id, (round + n) % 3 === 0 ? undefined : [path]);
      answers.push(`${done.status} ${done.body.code ?? ""}`.trim());
    }
  };
  await Promise.all(paths.map(person));
  // Deployed by another's deploy of everything meanwhile, a draft is not there to deploy.
  expect(
    [...new Set(answers)].filter((one) => !/^(201|404 .*|409 nothing_to_deploy)$/.test(one)),
  ).toEqual([]);
  expect({ ...(await live(id)), ...(await drafts(id)) }).toEqual(last);
}, 120_000);
