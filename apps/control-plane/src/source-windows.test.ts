import { Database, sql } from "@volvel/db";
import { createTestDatabase } from "@volvel/db/testing";
import { createTestMssql, createTestMysql, sourceEngineMissing } from "@volvel/db/testing-sources";
import { openSourceReader, type ServedSource } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

/**
 * A window read by a time without a zone, over the days the clocks change (#1019), in each kind of
 * database. A replace deletes the rows whose moment, as the platform's table holds it, is from the
 * window's lower bound to its upper one. So the read must give exactly those rows, whichever hour a
 * bound falls in: one it does not give is lost, and one more is there twice.
 */

/** Each zone, with a day its clocks go back and a day they go forward. */
const CHANGES: [zone: string, back: string, forward: string][] = [
  ["Europe/Madrid", "2026-10-25", "2026-03-29"],
  // Half an hour from the others west of UTC.
  ["America/St_Johns", "2026-11-01", "2026-03-08"],
  // 45 minutes from the others, east of UTC.
  ["Pacific/Chatham", "2026-04-05", "2026-09-27"],
  // Its clocks move by half an hour.
  ["Australia/Lord_Howe", "2026-04-05", "2026-10-04"],
];
const QUARTER = 900_000;
const DAY = 86_400_000;
const text = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Every quarter hour the clocks can show from a day before each change to a day after it. */
const walls = CHANGES.flatMap(([, ...days]) => days).flatMap((day) =>
  Array.from({ length: 3 * 96 }, (_, at) => text(Date.parse(day) - DAY + at * QUARTER)),
);
const rows = [...new Set(walls)].sort();
const values = rows.map((wall, at) => `(${at + 1}, '${wall.replace(" ", "T")}')`).join(", ");

interface Source {
  served: ServedSource;
  drop: () => Promise<void>;
}

async function postgres(): Promise<Source> {
  const made = await createTestDatabase();
  const db = new Database({ connectionString: made.connectionString });
  const run = (statement: string) => sql.raw(statement).execute(db.router.platform());
  await run("create table booked (n int primary key, at timestamp not null)");
  await run(`insert into booked values ${values}`);
  await db.close();
  const url = new URL(made.connectionString);
  return {
    served: {
      connector: "postgres",
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      schema: "public",
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      ssl: false,
    },
    drop: () => made.drop(),
  };
}

async function mysql(): Promise<Source> {
  const db = await createTestMysql();
  await db.query("create table booked (n int primary key, at datetime not null)");
  await db.query(`insert into booked values ${values}`);
  return {
    served: {
      connector: "mysql",
      host: db.host,
      port: db.port,
      database: db.database,
      user: db.readUser,
      password: db.readPassword,
      tls: "encrypt",
    },
    drop: () => db.drop(),
  };
}

async function sqlserver(snapshot: boolean): Promise<Source> {
  const db = await createTestMssql(undefined, { snapshot });
  await db.query("create table booked (n int primary key, at datetime2 not null)");
  // A SQL Server INSERT takes 1,000 rows at most.
  for (let at = 0; at < rows.length; at += 900) {
    const some = rows.slice(at, at + 900).map((wall, more) => `(${at + more + 1}, '${wall}')`);
    await db.query(`insert into booked values ${some.join(", ")}`);
  }
  return {
    served: {
      connector: "sqlserver",
      host: db.host,
      port: db.port,
      database: db.database,
      schema: "dbo",
      tls: "encrypt",
      signIn: { kind: "sql-login", user: db.readUser, password: db.readPassword },
    },
    drop: () => db.drop(),
  };
}

const noMysql = await sourceEngineMissing("mysql");
const noMssql = await sourceEngineMissing("mssql");

describe.each([
  ["Postgres", postgres, undefined],
  ["MySQL", mysql, noMysql],
  ["SQL Server", () => sqlserver(true), noMssql],
  ["SQL Server without snapshots", () => sqlserver(false), noMssql],
] as const)("a window by a time without a zone, in %s", (_, make, missing) => {
  let source: Source;
  beforeAll(async () => {
    if (!missing) source = await make();
  }, 60_000);
  afterAll(async () => {
    await source?.drop();
  }, 60_000);

  test.skipIf(missing).each(CHANGES)(
    "reads exactly the rows of its moments, whichever hour its bounds fall in: %s",
    async (zone, ...days) => {
      const reader = openSourceReader("s", source.served);
      const read = async (past?: { after: string; before?: string }) => {
        const found: { n: number; at: number }[] = [];
        const { chunks } = reader.read(
          "booked",
          [{ name: "n" }, { name: "at", conversion: { zone } }],
          past ? { past: { column: "at", included: true, zone, ...past } } : {},
        );
        for await (const chunk of chunks)
          for (const [n, at] of chunk)
            found.push({ n: Number(n), at: Date.parse(String(at).replace("+00", "Z")) });
        return found.sort((a, b) => a.n - b.n);
      };
      try {
        // Each row and its moment, as a full read lands them in the platform's table.
        const held = await read();
        expect(held).toHaveLength(rows.length);
        for (const day of days) {
          // The change is a moment of this day in UTC, or of the one before.
          for (let at = -DAY; at < DAY; at += 2 * QUARTER) {
            const after = Date.parse(day) + at;
            const before = after + 3 * QUARTER;
            const past = { after: `${text(after)}+00`, before: `${text(before)}+00` };
            const deleted = held.filter((row) => row.at >= after && row.at < before);
            expect(await read(past), JSON.stringify(past)).toEqual(deleted);
          }
        }
      } finally {
        await reader.close();
      }
    },
    120_000,
  );
});

test("a zone whose name the Postgres source does not know is read by the source's own name for it", async () => {
  const source = await postgres();
  const reader = openSourceReader("s", source.served);
  const first = async (zone: string) => {
    const [row] = await reader.sample("booked", [{ name: "at", conversion: { zone } }], 1);
    const read = reader.read("booked", [{ name: "n" }], {
      past: { column: "at", after: "2026-10-26 00:00:00+00", included: true, zone },
    });
    let n = 0;
    for await (const chunk of read.chunks) n += chunk.length;
    return { row, n, high: read.summary().highMark };
  };
  try {
    // The names Node and browsers give, and the ones that Debian's Postgres knows.
    for (const [ours, theirs] of [
      ["Asia/Calcutta", "Asia/Kolkata"],
      ["Europe/Kiev", "Europe/Kyiv"],
      ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"],
    ] as const) {
      expect(await first(ours), ours).toEqual(await first(theirs));
    }
    await expect(first("Nowhere/Here")).rejects.toThrow();
  } finally {
    await reader.close();
    await source.drop();
  }
});
