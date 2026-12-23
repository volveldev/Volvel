import { sql } from "@volvel/db";
import { loseAnswers } from "@volvel/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { startTestApp, type TestApp } from "./testing.js";
import { bundle, manifest, place } from "./testing-flows.js";

type Reference = { references: string; onDelete?: string };
const table = (path: string, columns: Record<string, Reference> = {}, key?: string) =>
  manifest(
    "table",
    path,
    {
      columns: {
        name: { type: "text" },
        ...Object.fromEntries(
          Object.entries(columns).map(([name, one]) => [name, { type: "reference", ...one }]),
        ),
      },
    },
    key,
  );

describe.each([
  ["the instance's database", false],
  ["a database of the tenant's own", true],
])("the references of a deploy, with the tables in %s", (_, tablesInOwnDatabase) => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp({ tablesInOwnDatabase });
  }, 60_000);
  afterAll(() => t?.stop());

  /** Each foreign key in the database: the column, the table it points at, and its rule (`a`: refuse, `c`: cascade). */
  async function keys(workspace: string) {
    const schema = workspaceSchema(workspace);
    const { rows } = await sql<{ key: string }>`
      select concat(f.name, '.', c.name, ' -> ', o.name, ' ', k.confdeltype,
        case when exists (
          select 1 from pg_index i
          where i.indrelid = k.conrelid and i.indkey[0] = k.conkey[1]
        ) then '' else ' without an index' end) as key
      from pg_constraint k
      join data_table f on k.conrelid = to_regclass(format('%I.%I', ${schema}::text, f.physical_name))
      join data_table o on k.confrelid = to_regclass(format('%I.%I', ${schema}::text, o.physical_name))
      join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
      join data_column c on c.table_id = f.id and c.physical_name = a.attname
      where k.contype = 'f' and f.workspace_id = ${workspace} and o.workspace_id = ${workspace}
      order by 1`.execute(t.tables);
    return rows.map((row) => row.key);
  }

  test("are as the last deploy says, whatever the order of the tables", async () => {
    // The first refers to a table that the same deploy makes after it, and to itself.
    const p = await place(t, [
      table("a", { to: { references: "z" }, parent: { references: "a" } }),
      table("m", {}, "kept"),
      table("z"),
    ]);
    expect(await keys(p.workspace)).toEqual(["a.parent -> a a", "a.to -> z a"]);

    // One goes over to another table, one gets another rule, and one is new.
    await p.deploy([
      table("a", { to: { references: "m" }, parent: { references: "a", onDelete: "cascade" } }),
      table("m", { up: { references: "z" } }, "kept"),
      table("z"),
    ]);
    expect(await keys(p.workspace)).toEqual(["a.parent -> a c", "a.to -> m a", "m.up -> z a"]);

    // The table has a new name, and another table takes the old one.
    await p.deploy([
      table("a", { to: { references: "renamed" } }),
      table("m", {}, "other"),
      table("renamed", { up: { references: "m" } }, "kept"),
    ]);
    expect(await keys(p.workspace)).toEqual(["a.to -> renamed a", "renamed.up -> m a"]);

    // A table that goes takes its own keys with it, and they come back with it.
    await p.deploy([table("m", {}, "other"), table("renamed", {}, "kept")]);
    expect(await keys(p.workspace)).toEqual([]);
    const back = [
      table("a", { to: { references: "renamed" } }),
      table("m", {}, "other"),
      table("renamed", { up: { references: "m" } }, "kept"),
    ];
    await p.deploy(back);
    expect(await keys(p.workspace)).toEqual(["a.to -> renamed a", "renamed.up -> m a"]);
  });

  test("are read when every table has its name, not while another takes the name of one that goes", async () => {
    const p = await place(t, [
      table("a", {}, "first"),
      table("b", {}, "second"),
      table("z", { to: { references: "b" } }),
    ]);
    const names = await t.tables
      .selectFrom("data_table")
      .select(["name", "physical_name"])
      .where("workspace_id", "=", p.workspace)
      .execute();
    const at = (name: string) =>
      sql.id(
        workspaceSchema(p.workspace),
        names.find((one) => one.name === name)?.physical_name as string,
      );
    await sql`with one as (insert into ${at("b")} (id) values (gen_random_uuid()) returning id)
      insert into ${at("z")} (id, "to") select gen_random_uuid(), id from one`.execute(t.tables);

    // "b" goes, "a" takes its name, and "z", which comes after both, refers to neither any more.
    const sent = bundle([table("b", {}, "first"), table("z")]);
    const uploaded = await t.admin.post(`${p.ws}/bundles`, sent);
    const deployed = await t.admin.post(`${p.ws}/deployments`, {
      bundleId: uploaded.body.id,
      allowDelete: ["b"],
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(await keys(p.workspace)).toEqual([]);
  });

  test("to a table that is not there refuse the deploy, and change nothing", async () => {
    const p = await place(t, [table("a", { to: { references: "z" } }), table("z")]);
    await expect(p.deploy([table("a", { to: { references: "z" } })])).rejects.toThrow(
      /refers to|no table/,
    );
    expect(await keys(p.workspace)).toEqual(["a.to -> z a"]);
  });

  test("are looked at once, not again for each table and model", async () => {
    const p = await place(t, []);
    let looks = 0;
    const stop = loseAnswers((statement) => {
      if (statement.includes('"data_column"."on_delete"')) looks += 1;
      return false;
    });
    try {
      await p.deploy([
        table("a"),
        table("b", { to: { references: "a" } }),
        table("c", { to: { references: "b" } }),
        manifest("model", "counts", { sql: "select count(*) as n from c" }),
      ]);
    } finally {
      stop();
    }
    expect(looks).toBe(1);
    expect(await keys(p.workspace)).toEqual(["b.to -> a a", "c.to -> b a"]);
  });
});
