import { openExternalMysql, relayedDb } from "@volvel/db";
import {
  createTestMysql,
  sourceEngineMissing,
  type TestSourceDatabase,
} from "@volvel/db/testing-sources";
import { describedCopyFacts } from "@volvel/manifest";
import { openSourceReader, type SourceReader, type SourceRow } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { findRows, getRow } from "./kernel/data/rows.js";
import { describedTable } from "./kernel/data/source-descriptions.js";
import { describedRowTarget, rowsOfAnswer } from "./kernel/data/source-script-reads.js";
import { mysqlSourceTables } from "./kernel/data/sources-mysql.js";

/**
 * The worker's reader of a MySQL source (decision 0023, #590), against #586's MySQL 8.4, read by a
 * login that may only `select`: every value as the text Postgres casts, one moment for a read,
 * the watermark's window, and the source's refusals in `sourceProblem`'s words. Skipped where
 * MySQL is not running; CI's job "Unit tests against MySQL and SQL Server" runs it.
 */

let db: TestSourceDatabase | undefined;

const served = (more: Record<string, unknown> = {}) => {
  if (!db) throw new Error("no MySQL");
  return {
    connector: "mysql" as const,
    host: db.host,
    port: db.port,
    database: db.database,
    user: db.readUser,
    // The test server signs its own certificate.
    tls: "encrypt" as const,
    password: db.readPassword,
    ...more,
  };
};

async function withReader<T>(
  work: (reader: SourceReader) => Promise<T>,
  more: Record<string, unknown> = {},
) {
  const reader = openSourceReader("vetsupply", served(more));
  try {
    return await work(reader);
  } finally {
    await reader.close();
  }
}

async function all(
  reader: SourceReader,
  table: string,
  columns: Parameters<SourceReader["read"]>[1],
  options?: Parameters<SourceReader["read"]>[2],
) {
  const read = reader.read(table, columns, options);
  const rows: SourceRow[] = [];
  for await (const chunk of read.chunks) rows.push(...chunk);
  return { rows, summary: read.summary() };
}

const missing = await sourceEngineMissing("mysql");

beforeAll(async () => {
  if (missing) return;
  db = await createTestMysql();
  await db.query(`
    create table products (
      sku varchar(20) primary key,
      in_stock tinyint(1) not null,
      shelf tinyint,
      qty int unsigned,
      serial bigint unsigned,
      price decimal(38, 10),
      weight double,
      flags bit(1),
      mask bit(12),
      name varchar(80) character set utf8mb4,
      kind enum('food', 'toy'),
      tags set('new', 'sale'),
      doc json,
      made date,
      added datetime(6),
      seen timestamp(6) null,
      opens time,
      since year,
      spot point,
      photo blob
    ) engine = InnoDB;
    set session sql_mode = '';
    insert into products values
      ('A-1', 1, 4, 7, 18446744073709551615, 22925735115.8606511886, 1.5, b'1', b'101',
        'Biscuits 🐶 ñ', 'food', 'new,sale', '{"n": 1}', '2026-03-05', '2026-01-31 23:59:59.999999',
        '2026-01-31 10:17:17.000001', '-12:30:00', 2024, point(1, 2), x'00ff'),
      ('B-2', 0, null, null, 3, 0.5, null, b'0', b'0', 'Ball', 'toy', '', null, '0000-00-00',
        '0000-00-00 00:00:00', null, '25:00:00', 1999, null, null);
    create table orders (
      id int primary key,
      total decimal(10, 2) not null,
      updated_at datetime(6) not null,
      key by_update (updated_at)
    ) engine = InnoDB;
    create table legacy (id int primary key, note varchar(20)) engine = MyISAM;
    insert into legacy values (1, 'old');
    create table \`paraules_ñ\` (
      id int primary key,
      doc json,
      made json as (json_object('clé ñ', west)) virtual,
      kept json as (json_object('clé ñ', west)) stored,
      told varchar(40) as (json_unquote(json_extract(doc, '$.name'))),
      \`naïve\` varchar(20) character set utf8mb3,
      west varchar(20) character set latin1,
      wide varchar(20) character set utf16,
      kind enum('ñ', 'b') character set latin1,
      tags set('ñ', 'é')
    ) engine = InnoDB;
    insert into \`paraules_ñ\` (id, doc, \`naïve\`, west, wide, kind, tags) values
      (1, json_object('name', convert(x'C3B120F09F90B6' using utf8mb4)), convert(x'C3B1' using utf8mb4),
        convert(x'C3B1' using utf8mb4), convert(x'C3B1' using utf8mb4), 1, 3);
  `);
  // 2,000 orders, a minute apart, from 1 March 2026 in UTC.
  const values = Array.from(
    { length: 2000 },
    (_, at) =>
      `(${at + 1}, ${(at + 1) * 1.25}, timestamp('2026-03-01 00:00:00') + interval ${at} minute)`,
  ).join(", ");
  await db.query(`insert into orders values ${values}`);
}, 60_000);

afterAll(async () => {
  await db?.drop();
});

describe.skipIf(missing)("a MySQL source, read on a worker", () => {
  test("its tables are described from the catalog, each column tagged with its engine", async () => {
    const tables = await withReader((reader) => reader.describe());
    expect(tables.map((one) => one.name)).toEqual(["legacy", "orders", "paraules_ñ", "products"]);
    const products = tables.find((one) => one.name === "products");
    expect(products?.key).toBe("sku");
    expect(products?.engine).toBeUndefined();
    expect(products?.columns.slice(0, 5)).toEqual([
      {
        name: "sku",
        type: "varchar",
        connector: "mysql",
        columnType: "varchar(20)",
        charset: "utf8mb4",
        nullable: false,
      },
      {
        name: "in_stock",
        type: "tinyint",
        connector: "mysql",
        columnType: "tinyint(1)",
        nullable: false,
      },
      { name: "shelf", type: "tinyint", connector: "mysql", columnType: "tinyint", nullable: true },
      {
        name: "qty",
        type: "int",
        connector: "mysql",
        columnType: "int unsigned",
        nullable: true,
      },
      {
        name: "serial",
        type: "bigint",
        connector: "mysql",
        columnType: "bigint unsigned",
        nullable: true,
      },
    ]);
    // A table that keeps no snapshot says which engine it is.
    expect(tables.find((one) => one.name === "legacy")?.engine).toBe("MyISAM");
    expect(await withReader((reader) => reader.describe(["orders"]))).toHaveLength(1);
  });

  test("its tables are listed in parts, by name, with the size of each description", async () => {
    await withReader(async (reader) => {
      const first = await reader.list({ most: 2 });
      expect(first.map((one) => one.name)).toEqual(["legacy", "orders"]);
      expect(first.every((one) => one.size > 100)).toBe(true);
      const rest = await reader.list({ after: "paraules_ñ", most: 2 });
      expect(rest.map((one) => one.name)).toEqual(["products"]);
      // The estimate is at least what the description takes as JSON.
      const [products] = await reader.describe(["products"]);
      expect(rest[0]?.size).toBeGreaterThanOrEqual(JSON.stringify(products).length);
    });
  });

  test("every value is read as the text Postgres casts, each type by the MySQL map", async () => {
    const columns = [
      "sku",
      "in_stock",
      "shelf",
      "qty",
      "serial",
      "price",
      "weight",
      "flags",
      "mask",
      "name",
      "kind",
      "tags",
      "doc",
      "made",
      "added",
      "seen",
      "opens",
      "since",
      "spot",
    ].map((name) => ({ name, ...(name === "added" ? { conversion: { zone: "UTC" } } : {}) }));
    const { rows, summary } = await withReader((reader) => all(reader, "products", columns));
    expect(rows).toEqual([
      [
        "A-1",
        "1",
        "4",
        "7",
        // Past 2^63 - 1, every digit kept: the platform refuses it, with its row.
        "18446744073709551615",
        "22925735115.8606511886",
        "1.5",
        "1",
        "5",
        "Biscuits 🐶 ñ",
        "food",
        "new,sale",
        '{"n": 1}',
        "2026-03-05",
        "2026-01-31 23:59:59.999999+00",
        "2026-01-31 10:17:17.000001+00",
        "-12:30:00",
        "2024",
        "POINT(1 2)",
      ],
      [
        "B-2",
        "0",
        null,
        null,
        "3",
        "0.5000000000",
        null,
        "0",
        "0",
        "Ball",
        "toy",
        "",
        null,
        // Zero dates no Postgres date holds are read as empty.
        null,
        null,
        null,
        "25:00:00",
        "1999",
        null,
      ],
    ]);
    expect(summary).toMatchObject({ rows: 2, highMark: null });
    expect(summary.at).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?\+00$/);
    expect(summary.isolation).toBeUndefined();
  });

  test("text past ASCII is read as the source holds it, whichever type or character set holds it (#1017)", async () => {
    if (!db) throw new Error("no MySQL");
    // The server made the values from their code points, so no client character set is involved.
    const warned = vi.spyOn(console, "warn");
    const table = "paraules_ñ";
    const columns = ["doc", "made", "kept", "told", "naïve", "west", "wide", "kind", "tags"];
    const text = [
      '{"name": "ñ 🐶"}',
      '{"clé ñ": "ñ"}',
      '{"clé ñ": "ñ"}',
      "ñ 🐶",
      "ñ",
      "ñ",
      "ñ",
      "ñ",
      "ñ,é",
    ];
    const values = [{ name: "ñ 🐶" }, { "clé ñ": "ñ" }, { "clé ñ": "ñ" }, ...text.slice(3)];
    const asked = columns.map((name) => ({ name }));
    const direct = openExternalMysql(served());
    try {
      await withReader(async (reader) => {
        // An extract's read, and its preview's.
        expect((await all(reader, table, asked)).rows).toEqual([text]);
        expect(await reader.sample(table, asked, 5)).toEqual([text]);
        // The source's page, a widget and the assistant: read by the instance, and through a worker.
        const [described] = await reader.describe([table]);
        if (!described) throw new Error("not described");
        const target = describedRowTarget(described, "mysql", served().database);
        const through = relayedDb("mysql", async (statement) =>
          rowsOfAnswer(
            await reader.select(
              { ...statement, parameters: [...statement.parameters], table },
              { rows: 201, bytes: 240 * 1024 },
            ),
            target,
          ),
        );
        for (const by of [direct, through]) {
          const { items } = await findRows(by, target, { limit: 5 });
          expect(columns.map((name) => items[0]?.[name])).toEqual(values);
        }
      });
      // `mysql2` warns, once a value, of a JSON column read in no named character set.
      expect(warned).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
      await direct.destroy();
    }
  });

  test("a time without a zone is read in the zone the extract names, by Postgres's rule", async () => {
    const { rows } = await withReader((reader) =>
      all(reader, "products", [
        { name: "sku" },
        { name: "added", conversion: { zone: "America/Denver" } },
      ]),
    );
    expect(rows[0]).toEqual(["A-1", "2026-02-01 06:59:59.999999+00"]);
  });

  test("an incremental read takes the window's rows, and the highest value in the same moment", async () => {
    const { rows, summary } = await withReader((reader) =>
      all(reader, "orders", [{ name: "id" }, { name: "updated_at", conversion: { zone: "UTC" } }], {
        past: {
          column: "updated_at",
          after: "2026-03-02 09:00:00+00",
          included: true,
          zone: "UTC",
        },
      }),
    );
    // From minute 1,980 (the bound, included) to minute 1,999.
    expect(rows.map((row) => row[0])).toEqual(
      Array.from({ length: 20 }, (_, at) => String(1981 + at)),
    );
    expect(rows[0]?.[1]).toBe("2026-03-02 09:00:00.000000+00");
    expect(summary.highMark).toBe("2026-03-02 09:19:00+00");
  });

  test("a window's bounds are moments, turned into the column's own wall time in its zone", async () => {
    const { rows, summary } = await withReader((reader) =>
      all(reader, "orders", [{ name: "id" }], {
        past: {
          column: "updated_at",
          // 02:00 and 02:05 in Madrid, which is UTC+1 in March.
          after: "2026-03-01 01:00:00+00",
          before: "2026-03-01 01:05:00+00",
          included: true,
          zone: "Europe/Madrid",
        },
      }),
    );
    // The wall times 02:00 to 02:04 are minutes 120 to 124.
    expect(rows.map((row) => row[0])).toEqual(["121", "122", "123", "124", "125"]);
    // The column's highest wall time, as the moment it is in Madrid.
    expect(summary.highMark).toBe("2026-03-02 08:19:00+00");
  });

  test("a read is one moment: rows written while it runs are not in it", async () => {
    if (!db) throw new Error("no MySQL");
    const source = db;
    const before = await source.query<{ n: number; sum: string }>(
      "select count(*) as n, sum(total) as sum from orders",
    );
    const { rows } = await withReader(async (reader) => {
      const read = reader.read("orders", [{ name: "id" }, { name: "total" }], { fetchRows: 100 });
      const taken: SourceRow[] = [];
      let wrote = false;
      for await (const chunk of read.chunks) {
        taken.push(...chunk);
        if (!wrote) {
          // A second session changes rows the read has not reached, and adds some.
          wrote = true;
          await source.query(
            "update orders set total = total + 1000 where id > 1500; insert into orders values (5001, 1, now()), (5002, 1, now())",
          );
        }
      }
      return { rows: taken, summary: read.summary() };
    });
    try {
      expect(rows).toHaveLength(Number(before[0]?.n));
      const sum = rows.reduce((total, row) => total + Number(row[1]), 0);
      expect(sum.toFixed(2)).toBe(Number(before[0]?.sum).toFixed(2));
    } finally {
      await source.query(
        "update orders set total = total - 1000 where id > 1500; delete from orders where id > 5000",
      );
    }
  });

  test("a MyISAM table is read all the same, and the read says it was not one moment", async () => {
    const { rows, summary } = await withReader((reader) =>
      all(reader, "legacy", [{ name: "id" }, { name: "note" }]),
    );
    expect(rows).toEqual([["1", "old"]]);
    expect(summary.isolation).toBe("none");
  });

  test("a preview reads a few rows", async () => {
    const rows = await withReader((reader) =>
      reader.sample("orders", [{ name: "id" }, { name: "updated_at" }], 2),
    );
    expect(rows).toEqual([
      ["1", "2026-03-01 00:00:00.000000+00"],
      ["2", "2026-03-01 00:01:00.000000+00"],
    ]);
  });

  test("a column or a table gone since the deploy ends the read with words that say to deploy again", async () => {
    const changed =
      'The table orders of the data source "vetsupply", or one of its columns, is gone or changed since the last deploy. Deploy again to read its columns.';
    await expect(
      withReader((reader) =>
        all(reader, "orders", [{ name: "id" }], {
          expect: [{ name: "id", type: "int", column: "text", conversion: null }],
        }),
      ),
    ).rejects.toThrow(changed);
    await expect(
      withReader((reader) => all(reader, "orders", [{ name: "id" }, { name: "gone" }])),
    ).rejects.toThrow(changed);
    await expect(withReader((reader) => all(reader, "nowhere", [{ name: "id" }]))).rejects.toThrow(
      /The table nowhere of the data source "vetsupply"/,
    );
    // As the deploy read it: the same column type and conversion.
    const { rows } = await withReader((reader) =>
      all(reader, "orders", [{ name: "id" }], {
        expect: [{ name: "id", type: "int", column: "integer", conversion: null }],
        past: { column: "id", after: "1999", included: false },
      }),
    );
    expect(rows).toEqual([["2000"]]);
  });

  test("its refusals are said in the shared words, never the driver's", async () => {
    const said = (more: Record<string, unknown>) =>
      withReader((reader) => reader.describe(), more).then(
        () => "read",
        (error: Error) => [(error as { code?: string }).code, error.message],
      );
    expect(await said({ password: "wrong" })).toEqual([
      "source_refused",
      'The data source "vetsupply" refused the user name or password.',
    ]);
    expect(await said({ password: undefined })).toEqual([
      "source_refused",
      'No password is set for the data source "vetsupply". Change it and type the password.',
    ]);
    expect(await said({ database: "build0120_590_nowhere" })).toEqual([
      "source_refused",
      'The data source "vetsupply" has no database by that name that its user may read.',
    ]);
    // The test server signs its own certificate, which `verify` refuses.
    expect(await said({ tls: "verify" })).toEqual([
      "source_refused",
      expect.stringContaining("sent a certificate that could not be checked"),
    ]);
    expect(await said({ port: 1 })).toEqual([
      "source_unreachable",
      expect.stringContaining('The data source "vetsupply" could not be reached'),
    ]);
  });

  test("an address the worker host does not allow is never reached", async () => {
    const reader = openSourceReader("vetsupply", served(), {
      allowance: { allow: "10.0.0.0/8", setting: "WORKER_SOURCE_ALLOW" },
    });
    try {
      await expect(reader.describe()).rejects.toThrow(
        /a private address the worker host does not let workers reach\. An operator can allow it with WORKER_SOURCE_ALLOW/,
      );
    } finally {
      await reader.close();
    }
  });

  test("a statement the control plane compiled gives, through the worker, the rows a direct read gives", async () => {
    if (!db) throw new Error("no MySQL");
    // As the control plane reads a source it reaches (decision 0023), and as a script reads one only
    // workers reach (decision 0024 §9): the same statement, compiled by the same row layer.
    const direct = openExternalMysql({
      host: db.host,
      port: db.port,
      database: db.database,
      user: db.readUser,
      password: db.readPassword,
      tls: "encrypt",
    });
    const reader = openSourceReader("vetsupply", served());
    try {
      const table = (await mysqlSourceTables(direct, db.database)).find(
        (one) => one.name === "products",
      );
      if (!table) throw new Error("no products");
      const [described] = await reader.describe(["products"]);
      if (!described) throw new Error("not described");
      const target = describedRowTarget(described, "mysql", db.database);
      const through = relayedDb("mysql", async (statement) =>
        rowsOfAnswer(
          await reader.select(
            { ...statement, parameters: [...statement.parameters], table: "products" },
            { rows: 201, bytes: 240 * 1024 },
          ),
          target,
        ),
      );
      for (const query of [{ sort: ["sku"] }, { filter: { column: "in_stock", value: true } }]) {
        const viaWorker = await findRows(through, target, query);
        expect(viaWorker.items.length).toBeGreaterThan(0);
        expect(viaWorker).toEqual(await findRows(direct, table, query));
      }
      expect(await getRow(through, target, "A-1")).toEqual(await getRow(direct, table, "A-1"));
      // Its transaction is read-only, whatever the statement.
      await expect(
        reader.select(
          { sql: "create table should_not_be (id int)", parameters: [], table: "products" },
          { rows: 1, bytes: 1024 },
        ),
      ).rejects.toThrow();
    } finally {
      await reader.close();
      await direct.destroy();
    }
  });

  test("Next through a worker reaches every row, whatever a source's table is sorted by", async () => {
    if (!db) throw new Error("no MySQL");
    await db.query(`
      create table paged (
        id int primary key, big bigint, amount decimal(38, 10), at datetime(6),
        stage enum('wait', 'open', 'held', 'done'), days set('sun', 'mon', 'fri')
      );
      insert into paged values
        (1, 1152921504606846977, 22925735115.8606511881, '2026-01-01 00:00:00.000001', 'wait', 'sun'),
        (2, 1152921504606846978, 22925735115.8606511882, '2026-01-01 00:00:00.000002', 'open', 'mon'),
        (3, 1152921504606846979, 22925735115.8606511883, '2026-01-01 00:00:00.000003', 'open', 'sun,mon'),
        (4, 1152921504606846980, 22925735115.8606511884, '2026-01-01 00:00:00.000004', 'held', 'fri'),
        (5, 1152921504606846981, 22925735115.8606511885, '2026-01-01 00:00:00.000005', 'done', 'mon,fri'),
        (6, null, null, null, null, null);
    `);
    const { database } = db;
    const read = await withReader(async (reader) => {
      const [described] = await reader.describe(["paged"]);
      // As the control plane keeps a worker's answer.
      const kept = describedTable(described);
      if (!kept) throw new Error("not kept");
      const target = describedRowTarget(kept, "mysql", database);
      const through = relayedDb("mysql", async (statement) =>
        rowsOfAnswer(
          await reader.select(
            { ...statement, parameters: [...statement.parameters], table: "paged" },
            { rows: 201, bytes: 240 * 1024 },
          ),
          target,
        ),
      );
      const met: Record<string, unknown[]> = {};
      for (const sort of ["big", "amount", "at", "stage", "days"]) {
        const ids: unknown[] = [];
        let after: unknown[] | undefined;
        for (let page = 0; page < 5; page += 1) {
          const found = await findRows(through, target, {
            sort: [sort],
            limit: 2,
            ...(after ? { after } : {}),
          });
          ids.push(...found.items.map((row) => Number(row.id)));
          if (!found.nextAfter) break;
          after = JSON.parse(JSON.stringify(found.nextAfter));
        }
        met[sort] = ids;
      }
      return met;
    });
    const every = [1, 2, 3, 4, 5, 6];
    expect(read).toEqual({ big: every, amount: every, at: every, stage: every, days: every });
  });

  test("its tables say about how many rows they hold, and the copy that suits them (#672)", async () => {
    await db?.query(`
      create table stamped (
        visit_no int primary key,
        note varchar(20),
        stamp timestamp(3) not null default current_timestamp(3) on update current_timestamp(3)
      ) engine = InnoDB;
      insert into stamped (visit_no, note) values (1, 'a'), (2, 'b');
      analyze table orders, stamped;
    `);
    try {
      const tables = await withReader((reader) => reader.describe(["orders", "stamped"]));
      // As the control plane keeps a worker's answer, then says it.
      const kept = (table: unknown) => {
        const found = describedTable(table);
        if (!found) throw new Error("not kept");
        return found;
      };
      const named = (name: string) => tables.find((one) => one.name === name);
      const orders = describedCopyFacts(kept(named("orders")));
      expect(orders.rows).toMatchObject({ exact: false });
      expect(orders.rows?.estimate).toBeGreaterThan(1000);
      // A datetime has no time zone: its zone is for a person to name.
      expect(orders.changes).toEqual({ column: "updated_at", type: "datetime(6)", zone: true });
      expect(orders.suggestion).toMatchObject({
        copy: "changed",
        by: "updated_at",
        key: ["id"],
        nameZone: true,
      });
      // A column MySQL sets on every change says when a row changed, whatever its name.
      const stamped = describedCopyFacts(kept(named("stamped")));
      expect(stamped.rows).toEqual({ estimate: 2, exact: false });
      expect(stamped.changes).toEqual({ column: "stamp", type: "timestamp(3)" });
      expect(stamped.suggestion).toEqual({
        copy: "changed",
        by: "stamp",
        key: ["visit_no"],
        reason:
          "Rows whose stamp is newer than the last copy, matched on visit_no. The first run copies everything.",
      });
      // A worker older than 0.12.2 says no count: none is shown, not a zero.
      const { rows: _unsaid, ...old } = named("stamped") ?? { rows: null };
      expect(describedCopyFacts(kept(old))).not.toHaveProperty("rows");
    } finally {
      await db?.query("drop table stamped");
    }
  });
});
