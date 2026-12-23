import { sql } from "@volvel/db";
import { isCommit, loseAnswers } from "@volvel/db/testing";
import { type Bundle, type BundleManifest, bundleDigest, formatFor } from "@volvel/manifest";
import { anyManifest, anyText, fc, PROPERTY_TIMEOUT, runs, sound } from "@volvel/manifest/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { mutate } from "./kernel/audit.js";
import { deployConsoleManaged, whatRuns } from "./kernel/authoring.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script } from "./testing-flows.js";

/**
 * What is deployed again changes nothing (#659): generated resources, deployed one time after the
 * other, at the same moment, and again after an answer was lost, from the CLI and in the console.
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;
beforeAll(async () => {
  t = await startTestApp({ maxConnections: 12 });
  p = await place(t, [script("work")]);
}, 60_000);
afterAll(() => t?.stop());

const words = anyText
  .map((text) => [...text.replaceAll("\0", "")].slice(0, 80).join(""))
  .filter((text) => text.trim() !== "");
const type = fc.constantFrom("text", "integer", "number", "boolean", "date", "timestamp", "json");

/**
 * Resources that name one another, as a repository has them, with texts and shapes of any sort. A
 * column is named for its type: a deploy refuses to turn one that is there into another.
 */
const connected = fc
  .record({
    text: words,
    columns: fc.dictionary(fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/), type, {
      minKeys: 1,
      maxKeys: 4,
    }),
    cron: fc.constantFrom("0 6 * * *", "H 3 * * 1", "*/5 * * * *"),
    left: fc.uniqueArray(fc.nat(8), { maxLength: 6 }),
  })
  .map(({ text, columns, cron, left }): BundleManifest[] => {
    const start = {
      type: "trigger",
      trigger: { type: "form", title: text, fields: [{ name: "who", label: text, type: "text" }] },
    };
    const call = { type: "script", script: "work" };
    const all = [
      manifest("table", "orders", {
        columns: Object.fromEntries(
          Object.entries(columns).map(([name, type]) => [`c_${name}_${type}`, { type }]),
        ),
      }),
      manifest("model", "counts", {
        sql: "select count(*) as n from orders",
        triggers: [{ type: "schedule", cron }],
      }),
      manifest("schedule", "nightly", { cron, script: "work", input: { text } }),
      manifest("trigger", "hook", { type: "webhook", script: "work" }),
      manifest("trigger", "heard", {
        type: "event",
        script: "work",
        event: "platform/table-changed",
      }),
      manifest("flow", "asks", {
        nodes: { start, done: { type: "set", values: { ok: "true" } } },
        edges: [{ from: "start", to: "done" }],
      }),
      manifest("flow", "hand", {
        nodes: { start: manual, call },
        edges: [{ from: "start", to: "call" }],
      }),
      manifest("query", "seen", { description: text, sql: "select 1 as one" }),
      { ...manifest("variable", "limit", { default: text }), title: text },
    ];
    const gone = new Set(left);
    // The model reads the table, and goes with it.
    if (gone.has(0)) gone.add(1);
    return [script("work", { description: text }), ...all.filter((_, at) => !gone.has(at))];
  });
/** #1287: a bundle with a null character in it is stored, and its deploy fails. */
const storable = (one: BundleManifest) => sound(one) && !JSON.stringify(one).includes("\\u0000");
/** Resources that stand alone, of any shape that their kind takes: a workspace has one theme. */
const alone = fc
  .tuple(
    fc.option(anyManifest("theme").filter(storable)),
    fc.array(anyManifest("variable").filter(storable), { maxLength: 2 }),
  )
  .map(([theme, variables]) => [
    ...(theme ? [{ ...theme, path: "looks" }] : []),
    ...variables.map((one, at) => ({ ...one, path: `any/v${at}` })),
  ])
  .map((all) => all.map(({ key: _key, ...one }) => ({ ...one, ownership: "code" as const })));
const resources = fc.tuple(connected, alone).map((parts): BundleManifest[] => parts.flat());

/** What the console holds: the ones that have no code, and call none. */
const inConsole = resources.map((given) =>
  given
    .filter((one) => ["table", "model", "query", "variable", "theme"].includes(one.kind))
    .map((one) => ({ ...one, ownership: "ui" as const })),
);

function bundle(manifests: BundleManifest[]): Bundle {
  const unsigned = {
    formatVersion: formatFor(1, manifests),
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export const work = { execute: async () => ({}) };",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) } as Bundle;
}

/** What a deploy is written down in, and what a person or a run writes: not what it leaves. */
const RECORDS = ["bundle", "deployment", "audit_entry", "event"];

/** Every row the platform keeps of a workspace, each table's in one order. */
async function kept(workspace: string) {
  const tables = await sql<{ name: string }>`
    select c.table_name as name from information_schema.columns c
    join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = 'public' and c.column_name = 'workspace_id' and t.table_type = 'BASE TABLE'
    order by 1
  `.execute(t.db);
  const found: Record<string, unknown[]> = {};
  for (const { name } of tables.rows) {
    if (RECORDS.includes(name) || name.startsWith("audit_entry")) continue;
    const { rows } = await sql<{ row: unknown }>`
      select to_jsonb(r) as row from ${sql.table(name)} r where workspace_id = ${workspace} order by to_jsonb(r)::text
    `.execute(t.db);
    if (rows.length > 0) found[name] = rows.map((one) => one.row);
  }
  return found;
}
/** What was audited, but for the requests of an operator, which each are. */
async function audited(workspace: string) {
  const found = await t.db
    .selectFrom("audit_entry")
    .select("action")
    .where("workspace_id", "=", workspace)
    .where("action", "!=", "operator.access")
    .orderBy("id")
    .execute();
  return found.map((one) => one.action);
}

/** What `volvel deploy` does: it uploads the bundle, then deploys it. */
async function send(content: Bundle) {
  const up = await t.admin.post(`${p.ws}/bundles`, content);
  if (up.status >= 300) return up;
  return t.admin.post(`${p.ws}/deployments`, { bundleId: up.body.id });
}
/** A deploy that did nothing to any of its resources, tables, models or triggers. */
const nothingNew = (summary: unknown, of: number) =>
  expect(summary).toMatchObject({
    created: 0,
    updated: 0,
    renamed: 0,
    deleted: 0,
    unchanged: of,
    data: [],
    changes: [],
    breaking: [],
    cautions: [],
    models: [],
  });

test(
  "a bundle deployed again leaves every row of the workspace as it was, and audits no change",
  async () => {
    await fc.assert(
      fc.asyncProperty(resources, fc.integer({ min: 1, max: 3 }), async (given, times) => {
        const content = bundle(given);
        const first = await send(content);
        expect(first.status, JSON.stringify(first.body)).toBe(201);
        const before = await kept(p.workspace);
        const said = (await audited(p.workspace)).length;
        const records: string[] = [];
        for (let at = 0; at < times; at += 1) {
          const again = await send(content);
          expect(again.status, JSON.stringify(again.body)).toBe(201);
          nothingNew(again.body.summary, given.length);
          records.push("bundle.uploaded", "deployment.created");
        }
        expect(await kept(p.workspace)).toEqual(before);
        expect((await audited(p.workspace)).slice(said)).toEqual(records);
      }),
      runs(7),
    );
  },
  PROPERTY_TIMEOUT,
);

test(
  "a bundle deployed from two to four places at the same moment is applied by one of them",
  async () => {
    await fc.assert(
      fc.asyncProperty(resources, fc.integer({ min: 2, max: 4 }), async (given, times) => {
        const content = bundle(given);
        const all = await Promise.all(Array.from({ length: times }, () => send(content)));
        const refused = all.filter((one) => one.status !== 201);
        expect(refused.map((one) => one.body)).toEqual([]);
        const changed = all.filter((one) => one.body.summary.unchanged !== given.length);
        expect(changed.length).toBeLessThanOrEqual(1);
        const before = await kept(p.workspace);
        nothingNew((await send(content)).body.summary, given.length);
        expect(await kept(p.workspace)).toEqual(before);
      }),
      runs(7),
    );
  },
  PROPERTY_TIMEOUT,
);

test(
  "a bundle deployed again because an answer was lost is applied once",
  async () => {
    const which = fc.array(fc.boolean(), { minLength: 1, maxLength: 6 });
    await fc.assert(
      fc.asyncProperty(resources, which, async (given, dice) => {
        const content = bundle(given);
        const lost = [...dice];
        const restore = loseAnswers((one) => isCommit(one) && (lost.shift() ?? false));
        let last: Awaited<ReturnType<typeof send>>;
        try {
          do last = await send(content);
          while (last.status >= 500);
        } finally {
          restore();
        }
        expect(last.status, JSON.stringify(last.body)).toBe(201);
        const before = await kept(p.workspace);
        nothingNew((await send(content)).body.summary, given.length);
        expect(await kept(p.workspace)).toEqual(before);
      }),
      runs(7),
    );
  },
  PROPERTY_TIMEOUT,
);

/** Workspaces that resources are made in by hand, each new. */
let made = 0;
async function devWorkspace() {
  made += 1;
  const { status, body } = await t.admin.post(`/tenants/${p.tenant}/workspaces`, {
    slug: `dev-${made}`,
    name: `Dev ${made}`,
    type: "dev",
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return { id: body.id as string, ws: `/tenants/${p.tenant}/workspaces/${body.id}` };
}

test(
  "what a workspace takes from its branch again leaves every row as it was",
  async () => {
    const { id } = await devWorkspace();
    const workspace = { id, tenantId: p.tenant };
    const principal = { type: "system" as const, id: null };
    const context = { principal } as unknown as Parameters<typeof mutate>[1];
    const take = async (given: BundleManifest[]) => {
      const ran = await whatRuns(t.db, id);
      return await mutate(t.db, context, (trx, audit) =>
        deployConsoleManaged(
          t.kernel,
          trx,
          audit,
          workspace as Parameters<typeof deployConsoleManaged>[3],
          principal as unknown as Parameters<typeof deployConsoleManaged>[4],
          given,
          "Pulled",
          [],
          ran,
        ),
      );
    };
    await fc.assert(
      fc.asyncProperty(inConsole, async (given) => {
        await take(given);
        const before = await kept(id);
        nothingNew((await take(given)).summary, given.length);
        expect(await kept(id)).toEqual(before);
      }),
      runs(7),
    );
  },
  PROPERTY_TIMEOUT,
);

test(
  "drafts deployed again because an answer was lost, or by two people at once, are applied once",
  async () => {
    const which = fc.array(fc.boolean(), { maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(
        inConsole,
        fc.integer({ min: 1, max: 3 }),
        which,
        async (given, times, dice) => {
          fc.pre(given.length > 0);
          const { id, ws } = await devWorkspace();
          for (const { path, kind, title, body } of given) {
            const draft = { kind, schemaVersion: 1, body, ...(title ? { title } : {}) };
            const saved = await t.admin.put(`${ws}/drafts/${path}`, draft);
            expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
          }
          const lost = [...dice];
          const restore = loseAnswers((one) => isCommit(one) && (lost.shift() ?? false));
          const deploy = async () => {
            for (;;) {
              const said = await t.admin.post(`${ws}/changes/deploy`, {});
              if (said.status < 500) return said;
            }
          };
          const said = await Promise.all(Array.from({ length: times }, deploy)).finally(restore);
          // Whoever comes second is told that there is nothing left to deploy.
          for (const one of said)
            expect([201, 400, 409], JSON.stringify(one.body)).toContain(one.status);
          const left = await t.db
            .selectFrom("resource_draft")
            .select("path")
            .where("workspace_id", "=", id)
            .execute();
          expect(left).toEqual([]);
          const there = await t.db
            .selectFrom("resource")
            .select(["path", "version"])
            .where("workspace_id", "=", id)
            .orderBy("path")
            .execute();
          expect(there).toEqual(
            given
              .map(({ path }) => ({ path, version: 1 }))
              .sort((a, b) => (a.path < b.path ? -1 : 1)),
          );
        },
      ),
      runs(5),
    );
  },
  PROPERTY_TIMEOUT,
);
