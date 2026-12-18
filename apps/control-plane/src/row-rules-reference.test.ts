import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { type DataScope, scopeFor, withData } from "./kernel/data/rows.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A row rule that follows a reference (#274): `client.code`, `clinic.code`, `client.owner`.
 * Each rule kind is tried through a reference and, on the same rows, on a column that copies
 * what the reference leads to. A person sees exactly the same rows either way.
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let data: Kysely<PlatformSchema>;
let tenant: string;
let dev: string;
let alice: Client;
let roles: Record<string, string>;
const people: Record<string, DataScope> = {};
const ids: Record<string, string> = {};

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;
const manifest = (path: string, body: Record<string, unknown>): BundleManifest => ({
  kind: "table",
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

const clinics = manifest("clinics", {
  columns: { code: { type: "text", required: true, unique: true }, name: { type: "text" } },
  display: "name",
  // Only a clinic's own people may read it: the pets' rules must not lean on this.
  policy: { type: "rules", rules: [{ allow: "read", when: { column: "code", in: "groups" } }] },
});
const clients = manifest("clients", {
  columns: {
    code: { type: "text", required: true, unique: true },
    name: { type: "text" },
    owner: { type: "uuid" },
  },
  display: "name",
  // Nobody held to the rules reads a client but its owner.
  policy: { type: "rules", rules: [{ allow: "all", when: { column: "owner", is: "principal" } }] },
});
const pets = (rules: unknown[]) =>
  manifest("pets", {
    columns: {
      name: { type: "text", required: true },
      client: { type: "reference", references: "clients" },
      clinic: { type: "reference", references: "clinics" },
    },
    policy: { type: "rules", rules },
  });
const throughReference = [
  { allow: "all", when: { column: "clinic.code", in: "groups" } },
  { allow: "read", when: { column: "client.code", equals: { attribute: "client_id" } } },
  { allow: "write", when: { column: "client.owner", is: "principal" } },
];
/** The same rules, on columns that hold copies of what the references lead to. */
const copied = manifest("pets_copied", {
  columns: {
    name: { type: "text", required: true },
    client_code: { type: "text" },
    client_owner: { type: "uuid" },
    clinic_code: { type: "text" },
  },
  policy: {
    type: "rules",
    rules: [
      { allow: "all", when: { column: "clinic_code", in: "groups" } },
      { allow: "read", when: { column: "client_code", equals: { attribute: "client_id" } } },
      { allow: "write", when: { column: "client_owner", is: "principal" } },
    ],
  },
});

function bundle(manifests: BundleManifest[]): Bundle {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export const x = 1;",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
async function deploy(manifests: BundleManifest[]) {
  const uploaded = await alice.post(`${ws()}/bundles`, bundle(manifests));
  if (uploaded.status >= 300) return uploaded;
  return alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
}
const physical = async (name: string) =>
  (
    await data
      .selectFrom("data_table")
      .select("physical_name")
      .where("workspace_id", "=", dev)
      .where("name", "=", name)
      .where("status", "=", "active")
      .executeTakeFirstOrThrow()
  ).physical_name;
/** The names of the rows of a table a person sees, read by SQL as their request would be. */
async function names(who: DataScope, table: string): Promise<string[]> {
  const target = sql.id(workspaceSchema(dev), await physical(table));
  const result = await withData(t.kernel, { tenantId: tenant, workspaceId: dev }, who, (trx) =>
    sql<{ name: string }>`select name from ${target} order by name`.execute(trx),
  );
  return result.rows.map((row) => row.name);
}
/** Whether a person may write a row as asked, inside a transaction that is then undone. */
async function writes(who: DataScope, table: string, statement: (target: Any) => Any) {
  const target = sql.id(workspaceSchema(dev), await physical(table));
  try {
    await withData(t.kernel, { tenantId: tenant, workspaceId: dev }, who, async (trx) => {
      const done = await statement(target).execute(trx);
      throw new Error(`done:${String(done.numAffectedRows ?? done.rows.length)}`);
    });
    return "no answer";
  } catch (error) {
    const message = (error as Error).message;
    return message.startsWith("done:") ? message.slice(5) : "refused";
  }
}

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const created = await t.admin.post("/tenants", { slug: "vets", name: "Vets" });
  tenant = created.body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@vets.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@vets.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "main", name: "Main", type: "dev" })
  ).body.id;
  data = (await t.kernel.data.forTenant(tenant)).owner;

  // A member of the Northside front desk.
  const mona = await alice.post(`/tenants/${tenant}/members`, {
    email: "mona@vets.example",
    name: "Mona",
    password: PASSWORD,
  });
  const northside = await alice.post(`/tenants/${tenant}/groups`, { name: "northside" });
  expect(northside.status, JSON.stringify(northside.body)).toBe(201);
  await alice.put(`/tenants/${tenant}/groups/${northside.body.id}/members/${mona.body.id}`);
  // A pet owner: client C-1 by attribute, and in Riverside's group of end users.
  const george = await alice.post(`/tenants/${tenant}/end-users`, {
    email: "george@owner.example",
  });
  expect(george.status, JSON.stringify(george.body)).toBe(201);
  await alice.patch(`/tenants/${tenant}/end-users/${george.body.endUser.id}`, {
    attributes: { client_id: "C-1" },
  });
  const riverside = await alice.post(`/tenants/${tenant}/end-user-groups`, { name: "riverside" });
  await alice.put(
    `/tenants/${tenant}/end-user-groups/${riverside.body.id}/members/${george.body.endUser.id}`,
  );
  // A service account that owns client C-2.
  const sam = await alice.post(`/tenants/${tenant}/service-accounts`, { name: "Sync" });
  expect(sam.status, JSON.stringify(sam.body)).toBe(201);
  ids.mona = mona.body.id;
  ids.george = george.body.endUser.id;
  ids.sam = sam.body.id;
  people.member = await scopeFor(t.kernel, tenant, { type: "member", id: mona.body.id }, false);
  people.endUser = await scopeFor(
    t.kernel,
    tenant,
    { type: "end_user", id: george.body.endUser.id },
    false,
  );
  people.serviceAccount = await scopeFor(
    t.kernel,
    tenant,
    { type: "service_account", id: sam.body.id },
    false,
  );
  people.nobody = { principalId: null, all: false };
}, 60_000);

afterAll(async () => {
  await t.stop();
});

describe("a row rule that follows a reference", () => {
  test("each kind of rule, through a reference, gives a person the rows the copied column does", async () => {
    const deployed = await deploy([clinics, clients, pets(throughReference), copied]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect((await alice.get(`${ws()}/tables/pets`)).body.policy.rules).toEqual(throughReference);
    // The functions the rules call are made for the data role alone: nobody else may run one.
    const run = await sql<{ name: string; public: boolean }>`
      select p.proname as name, has_function_privilege('public', p.oid, 'execute') as public
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = ${workspaceSchema(dev)} and p.prosecdef
    `.execute(data);
    expect(run.rows.length).toBeGreaterThan(0);
    expect(run.rows.filter((row) => row.public)).toEqual([]);

    // The rows, written as the platform, with the copies beside them.
    const schema = workspaceSchema(dev);
    const at = async (table: string) => sql.id(schema, await physical(table));
    const clinic = { northside: crypto.randomUUID(), riverside: crypto.randomUUID() };
    const client = { c1: crypto.randomUUID(), c2: crypto.randomUUID(), c3: crypto.randomUUID() };
    await sql`insert into ${await at("clinics")} (id, ${sql.id(await col("clinics", "code"))})
      values (${clinic.northside}, 'northside'), (${clinic.riverside}, 'riverside')`.execute(data);
    await sql`insert into ${await at("clients")} (id, ${sql.id(await col("clients", "code"))}, ${sql.id(await col("clients", "owner"))})
      values (${client.c1}, 'C-1', null), (${client.c2}, 'C-2', ${ids.sam}), (${client.c3}, 'C-3', null)`.execute(
      data,
    );
    const rows: [string, keyof typeof client, keyof typeof clinic][] = [
      ["Biscuit", "c1", "northside"],
      ["Pepper", "c1", "riverside"],
      ["Rosie", "c2", "northside"],
      ["Kiwi", "c2", "riverside"],
      ["Willow", "c3", "riverside"],
    ];
    const codes = { c1: "C-1", c2: "C-2", c3: "C-3" };
    const owners = { c1: null, c2: ids.sam, c3: null };
    for (const [name, who, where] of rows) {
      await sql`insert into ${await at("pets")} (id, ${sql.id(await col("pets", "name"))}, ${sql.id(await col("pets", "client"))}, ${sql.id(await col("pets", "clinic"))})
        values (${crypto.randomUUID()}, ${name}, ${client[who]}, ${clinic[where]})`.execute(data);
      await sql`insert into ${await at("pets_copied")} (id, ${sql.id(await col("pets_copied", "name"))}, ${sql.id(await col("pets_copied", "client_code"))}, ${sql.id(await col("pets_copied", "client_owner"))}, ${sql.id(await col("pets_copied", "clinic_code"))})
        values (${crypto.randomUUID()}, ${name}, ${codes[who]}, ${owners[who]}, ${where})`.execute(
        data,
      );
    }

    // The member, by the group in the clinic's code: Northside's pets.
    expect(await names(people.member as DataScope, "pets")).toEqual(["Biscuit", "Rosie"]);
    // The end user: their client's pets by the attribute, and Riverside's by their group.
    expect(await names(people.endUser as DataScope, "pets")).toEqual([
      "Biscuit",
      "Kiwi",
      "Pepper",
      "Willow",
    ]);
    // The service account, as the owner of its client.
    expect(await names(people.serviceAccount as DataScope, "pets")).toEqual(["Kiwi", "Rosie"]);
    expect(await names(people.nobody as DataScope, "pets")).toEqual([]);
    for (const who of Object.values(people)) {
      expect(await names(who, "pets")).toEqual(await names(who, "pets_copied"));
    }
    // Someone who may see every row does.
    expect(await names({ principalId: ids.mona as string, all: true }, "pets")).toHaveLength(5);
  });

  test("the table a reference leads to keeps its own rules, and they do not decide the rule's answer", async () => {
    // George reads no client and no clinic: the clients' rule is by owner, the clinics' by
    // group, and he is in Riverside's group of end users only.
    expect(await names(people.endUser as DataScope, "clients")).toEqual([]);
    expect(await names(people.member as DataScope, "clients")).toEqual([]);
    // The service account reads its own client, and only it.
    const codes = async (who: DataScope) => {
      const target = sql.id(workspaceSchema(dev), await physical("clients"));
      const code = sql.id(await col("clients", "code"));
      return (
        await withData(t.kernel, { tenantId: tenant, workspaceId: dev }, who, (trx) =>
          sql<{ code: string }>`select ${code} as code from ${target} order by 1`.execute(trx),
        )
      ).rows.map((row) => row.code);
    };
    expect(await codes(people.serviceAccount as DataScope)).toEqual(["C-2"]);
    expect(await codes(people.endUser as DataScope)).toEqual([]);
    // Yet each sees the pets the pets' rules give them (the test above), and nothing more: the
    // function the rule calls is the platform's, and a request cannot call it as its own.
    const fn = await sql<{ name: string }>`
      select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = ${workspaceSchema(dev)} and p.prosecdef
    `.execute(data);
    expect(fn.rows.length).toBe(3); // clinics.code, clients.code, clients.owner
    const privileges = await sql<{ public: boolean }>`
      select has_function_privilege('public', p.oid, 'execute') as public
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = ${workspaceSchema(dev)}
    `.execute(data);
    expect(privileges.rows.every((row) => !row.public)).toBe(true);
    // A query a person writes may not name it: functions are allowed by name, without a schema.
    const query = await alice.post(`${ws()}/queries/run`, {
      sql: `select * from ${fn.rows[0]?.name}()`,
    });
    expect(query.status).not.toBe(200);
  });

  test("a rule's function takes nothing from its caller: called directly, it answers only what the person's own claim allows", async () => {
    const schema = workspaceSchema(dev);
    const functions = await sql<{ name: string; args: number; body: string }>`
      select p.proname as name, p.pronargs as args, p.prosrc as body
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = ${schema} and p.prosecdef
    `.execute(data);
    // No argument at all: there is nothing to pass it but what the claim says.
    expect(functions.rows.map((one) => Number(one.args))).toEqual([0, 0, 0]);
    const byKind = (part: string) =>
      functions.rows.find((one) => one.body.includes(part))?.name as string;
    const groups = byKind("'groups'");
    const attribute = byKind("'client_id'");
    const principal = byKind("'principal'");
    // What each ID is, read as the platform.
    const codes = new Map<string, string>();
    for (const table of ["clinics", "clients"]) {
      const found = await sql<{ id: string; code: string }>`
        select id, ${sql.id(await col(table, "code"))} as code from ${sql.id(schema, await physical(table))}
      `.execute(data);
      for (const row of found.rows) codes.set(row.id, row.code);
    }
    // Called by hand on the data role's connection, as each person.
    const call = async (who: DataScope, name: string) =>
      (
        await withData(t.kernel, { tenantId: tenant, workspaceId: dev }, who, (trx) =>
          sql<{ id: string }>`select * from ${sql.id(schema, name)}() as f(id)`.execute(trx),
        )
      ).rows
        .map((row) => codes.get(row.id))
        .sort();
    const member = people.member as DataScope;
    const endUser = people.endUser as DataScope;
    const account = people.serviceAccount as DataScope;
    const nobody = people.nobody as DataScope;
    expect(await call(member, groups)).toEqual(["northside"]);
    expect(await call(endUser, groups)).toEqual(["riverside"]);
    expect(await call(account, groups)).toEqual([]);
    expect(await call(nobody, groups)).toEqual([]);
    expect(await call(endUser, attribute)).toEqual(["C-1"]);
    expect(await call(member, attribute)).toEqual([]);
    expect(await call(account, attribute)).toEqual([]);
    expect(await call(account, principal)).toEqual(["C-2"]);
    expect(await call(member, principal)).toEqual([]);
    expect(await call(nobody, principal)).toEqual([]);
    // A claim the connection writes itself is not believed: it is not signed.
    const forged = withData(
      t.kernel,
      { tenantId: tenant, workspaceId: dev },
      member,
      async (trx) => {
        await sql`select set_config('app.claim', ${JSON.stringify({ principal: "x", groups: ["riverside"], attrs: { client_id: "C-2" } })}, true)`.execute(
          trx,
        );
        return (
          await sql<{ id: string }>`select * from ${sql.id(schema, groups)}() as f(id)`.execute(trx)
        ).rows;
      },
    );
    await expect(forged.then((rows) => rows.length)).rejects.toThrow();
  });

  test("writes are held to the rules through the reference, as reads are", async () => {
    const clinicId = async (code: string) =>
      (
        await sql<{
          id: string;
        }>`select id from ${sql.id(workspaceSchema(dev), await physical("clinics"))} where ${sql.id(await col("clinics", "code"))} = ${code}`.execute(
          data,
        )
      ).rows[0]?.id;
    const northside = await clinicId("northside");
    const riverside = await clinicId("riverside");
    const name = sql.id(await col("pets", "name"));
    const clinic = sql.id(await col("pets", "clinic"));
    const member = people.member as DataScope;
    // Mona adds a pet at her clinic, and not at another's.
    expect(
      await writes(
        member,
        "pets",
        (target) =>
          sql`insert into ${target} (id, ${name}, ${clinic}) values (${crypto.randomUUID()}, 'New', ${northside})`,
      ),
    ).toBe("1");
    expect(
      await writes(
        member,
        "pets",
        (target) =>
          sql`insert into ${target} (id, ${name}, ${clinic}) values (${crypto.randomUUID()}, 'New', ${riverside})`,
      ),
    ).toBe("refused");
    // Nor moves one of hers to another clinic.
    expect(
      await writes(
        member,
        "pets",
        (target) => sql`update ${target} set ${clinic} = ${riverside} where ${name} = 'Biscuit'`,
      ),
    ).toBe("refused");
    // George reads his client's pets by the attribute, a read rule: he changes none of them.
    expect(
      await writes(
        people.endUser as DataScope,
        "pets",
        (target) => sql`update ${target} set ${name} = 'Renamed' where ${name} = 'Biscuit'`,
      ),
    ).toBe("0");
    // The service account writes its client's pets, through `client.owner`.
    expect(
      await writes(
        people.serviceAccount as DataScope,
        "pets",
        (target) => sql`update ${target} set ${name} = ${name} || '!'`,
      ),
    ).toBe("2");
  });

  test("the rule reads the other table by its keys, once for a statement, on rows of Fernhill's size", async () => {
    // About Fernhill's Clinics workspace: 1,200 clients and 6,000 pets.
    const schema = workspaceSchema(dev);
    const pets = sql.id(schema, await physical("pets"));
    const clientsTable = sql.id(schema, await physical("clients"));
    const clinicsTable = sql.id(schema, await physical("clinics"));
    const code = sql.id(await col("clients", "code"));
    await sql`insert into ${clientsTable} (id, ${code})
      select gen_random_uuid(), 'X-' || n from generate_series(1, 1200) n`.execute(data);
    await sql`insert into ${pets} (id, ${sql.id(await col("pets", "name"))}, ${sql.id(await col("pets", "client"))}, ${sql.id(await col("pets", "clinic"))})
      select gen_random_uuid(), 'P' || n,
        (select id from ${clientsTable} c where ${code} = 'X-' || (1 + n % 1200)),
        (select id from ${clinicsTable} where ${sql.id(await col("clinics", "code"))} = case when n % 2 = 0 then 'northside' else 'riverside' end)
      from generate_series(1, 6000) n`.execute(data);
    await sql`analyze ${pets}`.execute(data);
    await sql`analyze ${clientsTable}`.execute(data);
    const plan = async (who: DataScope, table = pets, where = sql``) => {
      const rows = (
        await withData(t.kernel, { tenantId: tenant, workspaceId: dev }, who, (trx) =>
          sql`explain (format json) select * from ${table} ${where}`.execute(trx),
        )
      ).rows as Any[];
      return { text: JSON.stringify(rows), top: rows[0]["QUERY PLAN"][0].Plan["Node Type"] };
    };
    // George's client is found once for the statement (an InitPlan), never once for each pet
    // (a SubPlan), and the pets are read as the copied column's rule reads them.
    const george = await plan({ ...(people.endUser as DataScope), groups: [] });
    expect(george.text).toContain("InitPlan");
    expect(george.text).not.toContain("SubPlan");
    const copiedTable = sql.id(schema, await physical("pets_copied"));
    expect(george.top).toBe((await plan(people.endUser as DataScope, copiedTable)).top);
    // One pet, by its ID, is found by the key.
    const one = await plan(
      people.endUser as DataScope,
      pets,
      sql`where id = ${crypto.randomUUID()}::uuid`,
    );
    expect(one.text).toContain("Index Scan");
    expect(one.text).not.toContain("SubPlan");
    // Inside, the client is found by its code's unique index, not by reading every client.
    const inside = JSON.stringify(
      (
        await sql`explain (format json) select id from ${clientsTable} where ${code}::text = any (array['C-1'])`.execute(
          data,
        )
      ).rows,
    );
    expect(inside).toContain("Index");
    expect(inside).not.toContain("Seq Scan");
    // Every rule, for the member: one read of the other tables for the statement, none per row.
    const mona = await plan(people.member as DataScope);
    expect(mona.text).toContain("InitPlan");
    expect(mona.text).not.toContain("SubPlan");
    // And the answers are still the right ones.
    expect(await names({ ...(people.endUser as DataScope), groups: [] }, "pets")).toEqual([
      "Biscuit",
      "Pepper",
    ]);
  });
});

describe("a path that does not lead anywhere is refused", () => {
  test("a reference the table does not have, a column that is not a reference, a step the next table does not have", async () => {
    const refused = async (column: string, message: string) => {
      const answer = await deploy([
        clinics,
        clients,
        pets([{ allow: "read", when: { column, in: "groups" } }]),
        copied,
      ]);
      expect(answer.status, JSON.stringify(answer.body)).toBe(400);
      expect(JSON.stringify(answer.body)).toContain(message);
    };
    await refused("owner.code", 'there is no column \\"owner\\"');
    await refused("name.code", '\\"name.code\\" follows \\"name\\", which is a text column');
    await refused(
      "client.home.code",
      '\\"client.home.code\\" reads \\"home\\", and \\"clients\\" has no such column',
    );
    // The bundle holds the table the reference leads to, so its column is checked at once.
    await refused(
      "client.nope",
      '\\"client.nope\\" reads \\"nope\\", and \\"clients\\" has no such column',
    );
  });

  test("a column the rule could not compare is refused, by the path", async () => {
    const answer = await deploy([
      clinics,
      manifest("clients", {
        columns: {
          code: { type: "text", required: true, unique: true },
          name: { type: "text" },
          owner: { type: "uuid" },
          active: { type: "boolean" },
        },
        policy: {
          type: "rules",
          rules: [{ allow: "all", when: { column: "owner", is: "principal" } }],
        },
      }),
      pets([{ allow: "read", when: { column: "client.active", in: "groups" } }]),
      copied,
    ]);
    expect(answer.status).toBe(400);
    expect(JSON.stringify(answer.body)).toContain(
      'a rule cannot compare the boolean column \\"client.active\\"',
    );
  });

  test("in the console: a table saved alone, and the column a rule reads, renamed or removed", async () => {
    const save = (path: string, body: Record<string, unknown>) =>
      alice.put(`${ws()}/resources/${path}`, {
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body,
      });
    // A table made in the console, whose rule reads a column the clients do not have.
    const made = await save("visits", {
      columns: { client: { type: "reference", references: "clients" } },
      policy: {
        type: "rules",
        rules: [
          { allow: "read", when: { column: "client.email", equals: { attribute: "email" } } },
        ],
      },
    });
    expect(made.status).toBe(400);
    expect(JSON.stringify(made.body)).toContain('\\"client.email\\" reads \\"email\\"');
    const fine = await save("visits", {
      columns: { client: { type: "reference", references: "clients" } },
      policy: {
        type: "rules",
        rules: [
          { allow: "read", when: { column: "client.code", equals: { attribute: "client_id" } } },
        ],
      },
    });
    expect(fine.status, JSON.stringify(fine.body)).toBe(201);

    // The clients, taken over in the console, cannot lose or rename `code` while rules read it.
    const takeOver = (columns: Record<string, unknown>) =>
      alice.put(`${ws()}/resources/clients`, {
        takeOver: true,
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body: {
          columns,
          policy: {
            type: "rules",
            rules: [{ allow: "all", when: { column: "owner", is: "principal" } }],
          },
        },
      });
    const removed = await takeOver({ name: { type: "text" }, owner: { type: "uuid" } });
    expect(removed.status).toBe(400);
    expect(JSON.stringify(removed.body)).toContain('\\"client.code\\" reads \\"code\\"');
    expect(JSON.stringify(removed.body)).toContain("pets");
    expect(JSON.stringify(removed.body)).toContain("visits");
    const renamed = await takeOver({
      number: { type: "text", required: true, unique: true, renamedFrom: "code" },
      name: { type: "text" },
      owner: { type: "uuid" },
    });
    expect(renamed.status).toBe(400);
    expect(renamed.body.detail).toContain(
      'A row rule of "pets", "visits" reads a column through a reference',
    );
    expect(JSON.stringify(renamed.body.errors)).toContain(
      '\\"pets\\": \\"client.code\\" reads \\"code\\"',
    );
    // Nothing changed: the rules still decide as before.
    expect(await names(people.member as DataScope, "pets")).toEqual(
      expect.arrayContaining(["Biscuit"]),
    );
  });
});

/**
 * A rule that follows two references (#281): a visit's `pet.client.code`, `pet.client.owner`,
 * `pet.clinic.code`. In a workspace of its own, against the same rules on copied columns.
 */
describe("a row rule that follows a chain of references", () => {
  const chainClinics = manifest("clinics", {
    columns: { code: { type: "text", required: true, unique: true } },
    policy: { type: "rules", rules: [{ allow: "read", when: { column: "code", in: "groups" } }] },
  });
  const chainClients = manifest("clients", {
    columns: {
      code: { type: "text", required: true, unique: true },
      owner: { type: "uuid" },
      vip: { type: "boolean" },
      home: { type: "reference", references: "clinics" },
    },
    policy: {
      type: "rules",
      rules: [{ allow: "all", when: { column: "owner", is: "principal" } }],
    },
  });
  // Nobody held to the rules reads a pet: no group is named after one. The visits' rules must
  // not lean on this.
  const chainPets = manifest("pets", {
    columns: {
      name: { type: "text", required: true },
      client: { type: "reference", references: "clients" },
      clinic: { type: "reference", references: "clinics" },
    },
    policy: { type: "rules", rules: [{ allow: "read", when: { column: "name", in: "groups" } }] },
  });
  const chainRules = [
    { allow: "all", when: { column: "pet.clinic.code", in: "groups" } },
    { allow: "read", when: { column: "pet.client.code", equals: { attribute: "client_id" } } },
    { allow: "write", when: { column: "pet.client.owner", is: "principal" } },
  ];
  const visits = (rules: unknown[]) =>
    manifest("visits", {
      columns: {
        name: { type: "text", required: true },
        pet: { type: "reference", references: "pets" },
      },
      policy: { type: "rules", rules },
    });
  const visitsCopied = manifest("visits_copied", {
    columns: {
      name: { type: "text", required: true },
      client_code: { type: "text" },
      client_owner: { type: "uuid" },
      clinic_code: { type: "text" },
    },
    policy: {
      type: "rules",
      rules: [
        { allow: "all", when: { column: "clinic_code", in: "groups" } },
        { allow: "read", when: { column: "client_code", equals: { attribute: "client_id" } } },
        { allow: "write", when: { column: "client_owner", is: "principal" } },
      ],
    },
  });
  const all = (rules: unknown[] = chainRules) => [
    chainClinics,
    chainClients,
    chainPets,
    visits(rules),
    visitsCopied,
  ];
  /** Each pet's name, by its ID, read as the platform. */
  const petNames = new Map<string, string>();

  beforeAll(async () => {
    const made = await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "chain",
      name: "Chain",
      type: "dev",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    dev = made.body.id;
  });

  test("each kind of rule, through two references, gives a person the rows the copied column does", async () => {
    const deployed = await deploy(all());
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect((await alice.get(`${ws()}/tables/visits`)).body.policy.rules).toEqual(chainRules);

    const schema = workspaceSchema(dev);
    const at = async (table: string) => sql.id(schema, await physical(table));
    const clinic = { northside: crypto.randomUUID(), riverside: crypto.randomUUID() };
    const client = { c1: crypto.randomUUID(), c2: crypto.randomUUID(), c3: crypto.randomUUID() };
    await sql`insert into ${await at("clinics")} (id, ${sql.id(await col("clinics", "code"))})
      values (${clinic.northside}, 'northside'), (${clinic.riverside}, 'riverside')`.execute(data);
    await sql`insert into ${await at("clients")} (id, ${sql.id(await col("clients", "code"))}, ${sql.id(await col("clients", "owner"))})
      values (${client.c1}, 'C-1', null), (${client.c2}, 'C-2', ${ids.sam}), (${client.c3}, 'C-3', null)`.execute(
      data,
    );
    const rows: [string, keyof typeof client, keyof typeof clinic][] = [
      ["Biscuit", "c1", "northside"],
      ["Pepper", "c1", "riverside"],
      ["Rosie", "c2", "northside"],
      ["Kiwi", "c2", "riverside"],
      ["Willow", "c3", "riverside"],
    ];
    const codes = { c1: "C-1", c2: "C-2", c3: "C-3" };
    const owners = { c1: null, c2: ids.sam, c3: null };
    for (const [name, who, where] of rows) {
      const pet = crypto.randomUUID();
      petNames.set(pet, name);
      await sql`insert into ${await at("pets")} (id, ${sql.id(await col("pets", "name"))}, ${sql.id(await col("pets", "client"))}, ${sql.id(await col("pets", "clinic"))})
        values (${pet}, ${name}, ${client[who]}, ${clinic[where]})`.execute(data);
      await sql`insert into ${await at("visits")} (id, ${sql.id(await col("visits", "name"))}, ${sql.id(await col("visits", "pet"))})
        values (${crypto.randomUUID()}, ${`V-${name}`}, ${pet})`.execute(data);
      await sql`insert into ${await at("visits_copied")} (id, ${sql.id(await col("visits_copied", "name"))}, ${sql.id(await col("visits_copied", "client_code"))}, ${sql.id(await col("visits_copied", "client_owner"))}, ${sql.id(await col("visits_copied", "clinic_code"))})
        values (${crypto.randomUUID()}, ${`V-${name}`}, ${codes[who]}, ${owners[who]}, ${where})`.execute(
        data,
      );
    }

    // The member, by the group in the code of the clinic of the pet: Northside's visits.
    expect(await names(people.member as DataScope, "visits")).toEqual(["V-Biscuit", "V-Rosie"]);
    // The end user: their client's pets' visits by the attribute, and Riverside's by their group.
    expect(await names(people.endUser as DataScope, "visits")).toEqual([
      "V-Biscuit",
      "V-Kiwi",
      "V-Pepper",
      "V-Willow",
    ]);
    // The service account, as the owner of the client of the pet.
    expect(await names(people.serviceAccount as DataScope, "visits")).toEqual([
      "V-Kiwi",
      "V-Rosie",
    ]);
    expect(await names(people.nobody as DataScope, "visits")).toEqual([]);
    for (const who of Object.values(people)) {
      expect(await names(who, "visits")).toEqual(await names(who, "visits_copied"));
    }
    // The tables on the way keep their own rules, and those do not decide the visits' answer:
    // no one held to the rules reads a pet, and George and Mona read no client.
    for (const who of Object.values(people)) expect(await names(who, "pets")).toEqual([]);
    expect(await names({ principalId: ids.mona as string, all: true }, "visits")).toHaveLength(5);
  });

  test("a rule's function still takes nothing, reads only the signed claim, and is the data role's alone", async () => {
    const schema = workspaceSchema(dev);
    const functions = await sql<{
      name: string;
      args: number;
      body: string;
      config: string[] | null;
      public: boolean;
    }>`
      select p.proname as name, p.pronargs as args, p.prosrc as body, p.proconfig as config,
        has_function_privilege('public', p.oid, 'execute') as public
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = ${schema} and p.prosecdef
    `.execute(data);
    // One for each path, kind and attribute: pet.clinic.code, pet.client.code, pet.client.owner.
    expect(functions.rows.map((one) => Number(one.args))).toEqual([0, 0, 0]);
    for (const one of functions.rows) {
      expect(one.name).toMatch(/^rr_/);
      expect(one.public).toBe(false);
      expect(one.config).toEqual(["search_path=pg_catalog, pg_temp"]);
      // One query, joining the pets to the table the next reference leads to.
      expect(one.body).toContain(" join ");
      expect(one.body).toContain("vx.claim()");
    }
    // Execute is granted by name, to the data role only.
    const grantees = await sql<{ grantee: string }>`
      select distinct grantee::regrole::text as grantee
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
        aclexplode(p.proacl) acl
      where n.nspname = ${schema} and p.prosecdef and acl.privilege_type = 'EXECUTE'
        and acl.grantee <> p.proowner
    `.execute(data);
    expect(grantees.rows).toHaveLength(1);
    // A query a person writes may not name it.
    const query = await alice.post(`${ws()}/queries/run`, {
      sql: `select * from ${functions.rows[0]?.name}()`,
    });
    expect(query.status).not.toBe(200);

    const byKind = (part: string) =>
      functions.rows.find((one) => one.body.includes(part))?.name as string;
    const call = async (who: DataScope, name: string) =>
      (
        await withData(t.kernel, { tenantId: tenant, workspaceId: dev }, who, (trx) =>
          sql<{ id: string }>`select * from ${sql.id(schema, name)}() as f(id)`.execute(trx),
        )
      ).rows
        .map((row) => petNames.get(row.id))
        .sort();
    const groups = byKind("'groups'");
    const attribute = byKind("'client_id'");
    const principal = byKind("'principal'");
    const member = people.member as DataScope;
    const endUser = people.endUser as DataScope;
    const account = people.serviceAccount as DataScope;
    const nobody = people.nobody as DataScope;
    // Called by hand as each person, each answers only the pets that person's rule matches.
    expect(await call(member, groups)).toEqual(["Biscuit", "Rosie"]);
    expect(await call(endUser, groups)).toEqual(["Kiwi", "Pepper", "Willow"]);
    expect(await call(account, groups)).toEqual([]);
    expect(await call(nobody, groups)).toEqual([]);
    expect(await call(endUser, attribute)).toEqual(["Biscuit", "Pepper"]);
    expect(await call(member, attribute)).toEqual([]);
    expect(await call(account, principal)).toEqual(["Kiwi", "Rosie"]);
    expect(await call(member, principal)).toEqual([]);
    expect(await call(nobody, principal)).toEqual([]);
    // A claim the connection writes itself is not believed.
    const forged = withData(
      t.kernel,
      { tenantId: tenant, workspaceId: dev },
      member,
      async (trx) => {
        await sql`select set_config('app.claim', ${JSON.stringify({ principal: ids.sam, groups: ["riverside"], attrs: { client_id: "C-2" } })}, true)`.execute(
          trx,
        );
        return (
          await sql<{ id: string }>`select * from ${sql.id(schema, principal)}() as f(id)`.execute(
            trx,
          )
        ).rows;
      },
    );
    await expect(forged.then((rows) => rows.length)).rejects.toThrow();
  });

  test("writes are held to the rules through two references", async () => {
    const pet = (name: string) =>
      [...petNames.entries()].find(([, one]) => one === name)?.[0] as string;
    const name = sql.id(await col("visits", "name"));
    const petColumn = sql.id(await col("visits", "pet"));
    const member = people.member as DataScope;
    // Mona adds a visit for a Northside pet, and not for a Riverside one, nor moves one there.
    expect(
      await writes(
        member,
        "visits",
        (target) =>
          sql`insert into ${target} (id, ${name}, ${petColumn}) values (${crypto.randomUUID()}, 'New', ${pet("Biscuit")})`,
      ),
    ).toBe("1");
    const kiwi = pet("Kiwi");
    expect(
      await writes(
        member,
        "visits",
        (target) =>
          sql`insert into ${target} (id, ${name}, ${petColumn}) values (${crypto.randomUUID()}, 'New', ${kiwi})`,
      ),
    ).toBe("refused");
    expect(
      await writes(
        member,
        "visits",
        (target) => sql`update ${target} set ${petColumn} = ${kiwi} where ${name} = 'V-Biscuit'`,
      ),
    ).toBe("refused");
    // George reads by a read rule, and changes nothing.
    expect(
      await writes(
        people.endUser as DataScope,
        "visits",
        (target) => sql`update ${target} set ${name} = 'Renamed' where ${name} = 'V-Biscuit'`,
      ),
    ).toBe("0");
    // The service account changes its client's pets' visits, through `pet.client.owner`.
    expect(
      await writes(
        people.serviceAccount as DataScope,
        "visits",
        (target) => sql`update ${target} set ${name} = ${name} || '!'`,
      ),
    ).toBe("2");
  });

  test("the chain is read once for a statement, by the keys, on rows of Fernhill's size", async () => {
    const schema = workspaceSchema(dev);
    const petsTable = sql.id(schema, await physical("pets"));
    const visitsTable = sql.id(schema, await physical("visits"));
    const clientsTable = sql.id(schema, await physical("clients"));
    const clinicsTable = sql.id(schema, await physical("clinics"));
    const code = sql.id(await col("clients", "code"));
    const petClient = sql.id(await col("pets", "client"));
    await sql`insert into ${clientsTable} (id, ${code})
      select gen_random_uuid(), 'X-' || n from generate_series(1, 1200) n`.execute(data);
    await sql`insert into ${petsTable} (id, ${sql.id(await col("pets", "name"))}, ${petClient}, ${sql.id(await col("pets", "clinic"))})
      select gen_random_uuid(), 'P' || n,
        (select id from ${clientsTable} c where ${code} = 'X-' || (1 + n % 1200)),
        (select id from ${clinicsTable} where ${sql.id(await col("clinics", "code"))} = case when n % 2 = 0 then 'northside' else 'riverside' end)
      from generate_series(1, 6000) n`.execute(data);
    await sql`insert into ${visitsTable} (id, ${sql.id(await col("visits", "name"))}, ${sql.id(await col("visits", "pet"))})
      select gen_random_uuid(), 'VR' || n, p.id
      from (select id, row_number() over () as n from ${petsTable}
        where ${sql.id(await col("pets", "name"))} ~ '^P[0-9]+$') p where p.n <= 3000`.execute(
      data,
    );
    for (const table of [petsTable, visitsTable, clientsTable, clinicsTable]) {
      await sql`analyze ${table}`.execute(data);
    }
    const plan = async (who: DataScope, where = sql``) =>
      JSON.stringify(
        (
          await withData(t.kernel, { tenantId: tenant, workspaceId: dev }, who, (trx) =>
            sql`explain (format json) select * from ${visitsTable} ${where}`.execute(trx),
          )
        ).rows,
      );
    // Each rule's function runs once for the statement (InitPlan), never once for each visit.
    for (const who of [
      { ...(people.endUser as DataScope), groups: [] },
      people.member as DataScope,
      people.serviceAccount as DataScope,
    ]) {
      const text = await plan(who);
      expect(text).toContain("InitPlan");
      expect(text).not.toContain("SubPlan");
    }
    const one = await plan(
      people.endUser as DataScope,
      sql`where id = ${crypto.randomUUID()}::uuid`,
    );
    expect(one).toContain("Index Scan");
    expect(one).not.toContain("SubPlan");
    // Inside, the client is found by its code's unique index, and its pets by the reference's.
    const inside = JSON.stringify(
      (
        await sql`explain (format json) select t0.id from ${petsTable} t0 join ${clientsTable} t1 on t1.id = t0.${petClient} where t1.${code}::text = 'X-5'`.execute(
          data,
        )
      ).rows,
    );
    expect(inside).toContain("Index");
    expect(inside).not.toContain("Seq Scan");
    expect(await names({ ...(people.endUser as DataScope), groups: [] }, "visits")).toEqual([
      "V-Biscuit",
      "V-Pepper",
    ]);
  });

  test("each broken step is refused, with the whole path", async () => {
    const refused = async (column: string, message: string) => {
      const answer = await deploy(all([{ allow: "read", when: { column, in: "groups" } }]));
      expect(answer.status, JSON.stringify(answer.body)).toBe(400);
      expect(JSON.stringify(answer.body)).toContain(message);
    };
    await refused(
      "pet.nope.code",
      '\\"pet.nope.code\\" reads \\"nope\\", and \\"pets\\" has no such column',
    );
    await refused(
      "pet.name.code",
      '\\"pet.name.code\\" follows \\"name\\" of \\"pets\\", which is a text column, not a reference',
    );
    await refused(
      "pet.client.nope",
      '\\"pet.client.nope\\" reads \\"nope\\", and \\"clients\\" has no such column',
    );
    await refused(
      "pet.client.vip",
      'a rule cannot compare the boolean column \\"pet.client.vip\\"',
    );
    await refused("pet.client.home.code", '\\"pet.client.home.code\\" takes 4 steps');
    // Nothing changed: the rules still decide as before.
    expect((await alice.get(`${ws()}/tables/visits`)).body.policy.rules).toEqual(chainRules);
  });

  test("the middle column, retired or renamed in the console, is refused", async () => {
    const takeOver = (columns: Record<string, unknown>) =>
      alice.put(`${ws()}/resources/pets`, {
        takeOver: true,
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body: {
          columns,
          policy: {
            type: "rules",
            rules: [{ allow: "read", when: { column: "name", in: "groups" } }],
          },
        },
      });
    const clinicColumn = { type: "reference", references: "clinics" };
    const removed = await takeOver({
      name: { type: "text", required: true },
      clinic: clinicColumn,
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(400);
    expect(removed.body.detail).toContain(
      'A row rule of "visits" reads a column through a reference',
    );
    expect(JSON.stringify(removed.body.errors)).toContain(
      '\\"visits\\": \\"pet.client.code\\" reads \\"client\\", and \\"pets\\" has no such column',
    );
    const renamed = await takeOver({
      name: { type: "text", required: true },
      owner: { type: "reference", references: "clients", renamedFrom: "client" },
      clinic: clinicColumn,
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(400);
    expect(JSON.stringify(renamed.body.errors)).toContain(
      '\\"visits\\": \\"pet.client.owner\\" reads \\"client\\"',
    );
    // The pets are as they were, and so is every answer.
    const columns = (await alice.get(`${ws()}/tables/pets`)).body.columns as Any[];
    expect(columns.find((one) => one.name === "client")?.status).toBe("active");
    expect(await names({ ...(people.endUser as DataScope), groups: [] }, "visits")).toEqual([
      "V-Biscuit",
      "V-Pepper",
    ]);
  });
});

/** A column's name in the database. */
async function col(table: string, name: string) {
  return (
    await data
      .selectFrom("data_column")
      .innerJoin("data_table", "data_table.id", "data_column.table_id")
      .select("data_column.physical_name")
      .where("data_table.workspace_id", "=", dev)
      .where("data_table.name", "=", table)
      .where("data_table.status", "=", "active")
      .where("data_column.name", "=", name)
      .executeTakeFirstOrThrow()
  ).physical_name;
}
