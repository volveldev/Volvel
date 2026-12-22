import {
  createTestMssql,
  sourceEngineMissing,
  type TestMssqlDatabase,
} from "@volvel/db/testing-sources";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openSourceReader, type ServedSqlServer, type SourceRow } from "./source.js";

/**
 * The worker's reader of a SQL Server source (decision 0023, #591), on two throwaway databases of
 * #586's SQL Server: one that allows snapshot isolation and one that does not, each read by a
 * login that may only read (`db_datareader`), as the docs advise binding one for extracts.
 */
const missing = await sourceEngineMissing("mssql");

let snapshot: TestMssqlDatabase;
let committed: TestMssqlDatabase;

const served = (db: TestMssqlDatabase, more: Partial<ServedSqlServer> = {}): ServedSqlServer => ({
  connector: "sqlserver",
  host: db.host,
  port: db.port,
  database: db.database,
  schema: "dbo",
  // The test server signs its own certificate.
  tls: "encrypt",
  signIn: { kind: "sql-login", user: db.readUser, password: db.readPassword },
  ...more,
});

const TABLE = `
  create table results (
    id int primary key,
    flag bit,
    small tinyint,
    big bigint,
    amount decimal(38, 10),
    price money,
    ratio float,
    name nvarchar(100),
    note nvarchar(max),
    day date,
    at datetime2(7),
    legacy datetime,
    stamp datetimeoffset(7),
    took time(7),
    guid uniqueidentifier,
    doc xml,
    blob varbinary(10),
    ver rowversion,
    v sql_variant,
    h hierarchyid
  );
  insert into results (id, flag, small, big, amount, price, ratio, name, note, day, at, legacy, stamp, took, guid, doc, blob, v, h)
  values
    (1, 1, 255, 9007199254740993, 22925735115.8606511886, 1.2345, 0.1, N'Ñandú 🦤', N'long', '2026-03-05',
     '9999-12-31T23:59:59.9999999', '2026-01-01T10:00:00.123', '2026-01-01T10:00:00.1234567+02:00', '23:59:59.9999999',
     'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11', '<a>1</a>', 0x0102, 12, hierarchyid::GetRoot()),
    (2, 0, 0, -1, -0.5, -12, 1.5e10, null, null, null, '2026-10-25T02:30:00', null, null, null, null, null, null, null, null),
    (3, null, null, null, null, null, null, null, null, null, '2026-11-01T00:00:00', null, null, null, null, null, null, null, null);
  create table [odd]]name] ([a b] int);
`;

beforeAll(async () => {
  if (missing) return;
  snapshot = await createTestMssql();
  committed = await createTestMssql(undefined, { snapshot: false });
  for (const db of [snapshot, committed]) await db.query(TABLE);
}, 120_000);

afterAll(async () => {
  await snapshot?.drop();
  await committed?.drop();
}, 60_000);

const all = async (chunks: AsyncIterable<SourceRow[]>) => {
  const rows: SourceRow[] = [];
  for await (const chunk of chunks) rows.push(...chunk);
  return rows;
};

describe.skipIf(missing)("reading a SQL Server source on a worker", () => {
  test("describes its tables and views: each column's type, and the key", async () => {
    const reader = openSourceReader("lab/results", served(snapshot));
    try {
      const tables = await reader.describe();
      expect(tables.map((one) => one.name)).toEqual(["odd]name", "results"]);
      const results = tables.find((one) => one.name === "results");
      expect(results).toMatchObject({ key: "id", connector: "sqlserver" });
      expect(results?.columns.map((one) => [one.name, one.type])).toEqual([
        ["id", "int"],
        ["flag", "bit"],
        ["small", "tinyint"],
        ["big", "bigint"],
        ["amount", "decimal"],
        ["price", "money"],
        ["ratio", "float"],
        ["name", "nvarchar"],
        ["note", "nvarchar"],
        ["day", "date"],
        ["at", "datetime2"],
        ["legacy", "datetime"],
        ["stamp", "datetimeoffset"],
        ["took", "time"],
        ["guid", "uniqueidentifier"],
        ["doc", "xml"],
        ["blob", "varbinary"],
        ["ver", "timestamp"],
        ["v", "sql_variant"],
        ["h", "hierarchyid"],
      ]);
      expect(results?.columns.find((one) => one.name === "amount")).toMatchObject({
        precision: 38,
        scale: 10,
        nullable: true,
      });
      expect(results?.columns.find((one) => one.name === "note")?.maxLength).toBe(-1);
      // The tables named, and a part of the list past a name, in the order of their code points.
      expect((await reader.describe(["results"])).map((one) => one.name)).toEqual(["results"]);
      const listed = await reader.list({ most: 1 });
      expect(listed.map((one) => one.name)).toEqual(["odd]name"]);
      expect(listed[0]?.size).toBeGreaterThan(JSON.stringify({ name: "odd]name" }).length);
      expect((await reader.list({ after: "odd]name", most: 5 })).map((one) => one.name)).toEqual([
        "results",
      ]);
    } finally {
      await reader.close();
    }
  });

  test("says about how many rows each table holds, from the catalog a reading login may see (#672)", async () => {
    // The login may only read (`db_datareader`): no partition statistics, the catalog's figure.
    const reader = openSourceReader("lab/results", served(snapshot));
    try {
      const tables = await reader.describe();
      expect(tables.find((one) => one.name === "results")?.rows).toBe(3);
      expect(tables.find((one) => one.name === "odd]name")?.rows).toBe(0);
    } finally {
      await reader.close();
    }
  });

  test("reads every value as the text Postgres takes, exactly", async () => {
    const reader = openSourceReader("lab/results", served(snapshot));
    try {
      const names = [
        "id",
        "flag",
        "small",
        "big",
        "amount",
        "price",
        "ratio",
        "name",
        "day",
        "at",
        "legacy",
        "stamp",
        "took",
        "guid",
        "doc",
        "v",
        "h",
      ];
      const read = reader.read(
        "results",
        names.map((name) => ({ name })),
      );
      const rows = await all(read.chunks);
      expect(rows[0]).toEqual([
        "1",
        "1",
        "255",
        "9007199254740993",
        "22925735115.8606511886",
        "1.2345",
        "1.0000000000000001e-001",
        "Ñandú 🦤",
        "2026-03-05",
        // Cut to the microsecond, never rounded into the year 10000, and read as UTC.
        "9999-12-31 23:59:59.9999990+00",
        // A datetime holds 300ths of a second: .123 is .1233333.
        "2026-01-01 10:00:00.1233330+00",
        "2026-01-01T08:00:00.1234560Z",
        "23:59:59.9999990",
        "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
        "<a>1</a>",
        "12",
        "/",
      ]);
      expect(rows[2]?.slice(1, 5)).toEqual([null, null, null, null]);
      expect(read.summary()).toMatchObject({
        rows: 3,
        isolation: "snapshot",
        highMark: null,
        // The source's clock, as Postgres writes a moment: the run's page and `volvel run` say it.
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?\+00$/),
      });
    } finally {
      await reader.close();
    }
  });

  test("reads a time without a zone in the extract's zone, by Postgres's rule", async () => {
    const reader = openSourceReader("lab/results", served(snapshot));
    try {
      const rows = await reader.sample(
        "results",
        [{ name: "at", conversion: { zone: "Europe/Paris" } }],
        2,
      );
      // 02:30 on 25 October 2026 happens twice in Paris: Postgres takes the second.
      expect(rows.map((row) => row[0])).toContain("2026-10-25 01:30:00+00");
    } finally {
      await reader.close();
    }
  });

  test("reads the rows past a watermark, and the highest value in the same moment", async () => {
    for (const db of [snapshot, committed]) {
      const reader = openSourceReader("lab/results", served(db));
      try {
        const read = reader.read(
          "results",
          [{ name: "id" }, { name: "at", conversion: { zone: "UTC" } }],
          {
            past: {
              column: "at",
              after: "2026-10-25 02:30:00+00",
              included: true,
              before: "9999-01-01T00:00:00Z",
              zone: "UTC",
            },
          },
        );
        const rows = await all(read.chunks);
        expect(rows.map((row) => row[0])).toEqual(["2", "3"]);
        expect(read.summary()).toMatchObject({
          rows: 2,
          highMark: "9999-12-31 23:59:59.999999+00",
          isolation: db.snapshot ? "snapshot" : "read committed",
        });
        // A rowversion is a watermark too: every write raises it.
        const versions = await all(
          reader.read("results", [{ name: "id" }], {
            past: { column: "ver", after: "0", included: false },
          }).chunks,
        );
        expect(versions).toHaveLength(3);
      } finally {
        await reader.close();
      }
    }
  });

  test("a real is copied with the digits it holds, and none that it does not (#1020)", async () => {
    await snapshot.query(`create table gauges (id int, level real, exact float);
      insert into gauges values (1, 0.1, 0.10000000149011612), (2, 16777216, 0.1), (3, null, null)`);
    const reader = openSourceReader("lab/results", served(snapshot));
    try {
      const columns = [{ name: "id" }, { name: "level" }, { name: "exact" }];
      const rows = await all(reader.read("gauges", columns).chunks);
      expect(rows[0]?.[1]).toBe("0.1");
      expect(rows.map((row) => row[1] && Number(row[1]))).toEqual([0.1, 16777216, null]);
      expect(rows.map((row) => row[2] && Number(row[2]))).toEqual([0.10000000149011612, 0.1, null]);
    } finally {
      await reader.close();
    }
  });

  test("the newest row is read, whatever digits its type keeps (#1018)", async () => {
    // Each type a window is read by, and every ending of a `datetime`'s thousandths: 0, 3 and 7.
    const last: [type: string, value: string][] = [
      ["datetime", "2026-01-01T11:00:00.120"],
      ["datetime", "2026-01-01T11:00:00.123"],
      ["datetime", "2026-01-01T11:00:00.127"],
      ["datetime", "2026-01-01T23:59:59.997"],
      ["smalldatetime", "2026-01-01T11:01:00"],
      ["datetime2(0)", "2026-01-01T11:00:01"],
      ["datetime2(3)", "2026-01-01T11:00:00.123"],
      ["datetime2(7)", "2026-01-01T11:00:00.1234567"],
      ["datetimeoffset(3)", "2026-01-01T11:00:00.123+02:00"],
      ["datetimeoffset(7)", "2026-01-01T11:00:00.1234567-05:30"],
    ];
    for (const db of [snapshot, committed]) {
      await db.query(
        last
          .map(
            ([type, value], at) => `create table newest_${at} (id int, changed ${type} not null);
              insert into newest_${at} values (1, '2026-01-01T04:00:00'), (2, '${value}');`,
          )
          .join("\n"),
      );
      const reader = openSourceReader("lab/results", served(db));
      try {
        for (const [at, [type, value]] of last.entries()) {
          const read = (after: string) =>
            all(
              reader.read(`newest_${at}`, [{ name: "id" }], {
                past: { column: "changed", after, included: true, zone: "UTC" },
              }).chunks,
            );
          const said = `${type} ${value}, ${db.snapshot ? "snapshot" : "read committed"}`;
          expect(await read("2026-01-01 03:00:00+00"), said).toEqual([["1"], ["2"]]);
        }
        const read = reader.read("newest_1", [{ name: "id" }], {
          past: { column: "changed", after: "2026-01-01 11:00:00.123333+00", included: true },
        });
        // The next run starts from the mark, as the table holds it, and still finds the row.
        expect(await all(read.chunks)).toEqual([["2"]]);
        expect(read.summary().highMark).toBe("2026-01-01 11:00:00.123333+00");
      } finally {
        await reader.close();
      }
    }
  });

  test("a column gone or changed since the deploy ends the read, saying to deploy again", async () => {
    const reader = openSourceReader("lab/results", served(snapshot));
    try {
      const read = reader.read("results", [{ name: "id" }], {
        expect: [{ name: "id", type: "int", column: "text", conversion: null }],
      });
      await expect(all(read.chunks)).rejects.toThrow(
        'The table results of the data source "lab/results", or one of its columns, is gone or changed since the last deploy. Deploy again to read its columns.',
      );
      await expect(all(reader.read("gone", [{ name: "id" }]).chunks)).rejects.toThrow(
        /gone or changed/,
      );
      // The table as the check read it goes to the source's schema history (decision 0026 §3),
      // a text's length in characters.
      const checked = reader.read("results", [{ name: "id" }], {
        expect: [{ name: "id", type: "int", column: "integer", conversion: null }],
      });
      expect(await all(checked.chunks)).toHaveLength(3);
      const described = checked.summary().described;
      expect(described).toMatchObject({ name: "results", key: "id", connector: "sqlserver" });
      expect(described?.columns.find((one) => one.name === "name")?.maxLength).toBe(100);
    } finally {
      await reader.close();
    }
  });

  test("its refusals are said in words, never the driver's", async () => {
    const wrong = openSourceReader(
      "lab/results",
      served(snapshot, {
        signIn: { kind: "sql-login", user: snapshot.readUser, password: "nope" },
      }),
    );
    await expect(wrong.describe()).rejects.toThrow(
      'The data source "lab/results" refused the SQL login or its password.',
    );
    await wrong.close();
    const nowhere = openSourceReader(
      "lab/results",
      served(snapshot, { database: "no_such_db_591" }),
    );
    await expect(nowhere.describe()).rejects.toThrow(
      'The data source "lab/results" has no database by that name, or its SQL login may not open it.',
    );
    await nowhere.close();
    const checked = openSourceReader("lab/results", served(snapshot, { tls: "verify" }));
    await expect(checked.describe()).rejects.toThrow(/certificate that could not be checked/);
    await checked.close();
  });
});
