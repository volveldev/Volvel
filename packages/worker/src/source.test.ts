import { randomBytes } from "node:crypto";
import { Socket } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { KEEP_ALIVE_MS, openSourceReader, type ServedPostgres, type SourceRow } from "./source.js";

/**
 * The worker's reader of a data source (decision 0018 §3), on a database of its own on the dev
 * stack's Postgres (or TEST_DATABASE_URL's), read by a login that may only `select`, as the
 * docs advise binding one for extracts.
 */
const adminUrl = new URL(
  process.env.TEST_DATABASE_URL ?? "postgres://platform:platform@localhost:54329/platform",
);
const name = `test_source_${randomBytes(6).toString("hex")}`;
const reader = `${name}_reader`;
const password = randomBytes(12).toString("hex");
let source: ServedPostgres;

async function admin<T>(database: string, work: (db: pg.Client) => Promise<T>): Promise<T> {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

beforeAll(async () => {
  await admin(adminUrl.pathname.slice(1), async (db) => {
    await db.query(`create database ${name}`);
    await db.query(`create role ${reader} login password '${password}'`);
  });
  await admin(name, async (db) => {
    await db.query(`
      create type order_state as enum ('open', 'shipped');
      create domain positive_int as int4 check (value > 0);
      create table visits (
        id bigint primary key,
        amount numeric(12, 2) not null,
        at timestamptz not null,
        local timestamp,
        day date,
        state order_state,
        tries positive_int,
        tags text[],
        price money,
        doc jsonb,
        big bigint
      );
      insert into visits
        select i, i * 1.25, timestamptz '2026-01-01 00:00:00.123456+00' + i * interval '1 minute',
          timestamp '2026-01-01 08:30:00.5', date '2026-03-05', 'open', 3, array['a', 'b'],
          12.5, '{"n": 1}', 9007199254740993
        from generate_series(1, 120) as i;
      create table keyless (a int, b int);
      grant usage on schema public to ${reader};
      grant select on all tables in schema public to ${reader};
    `);
  });
  source = {
    connector: "postgres",
    host: adminUrl.hostname,
    port: Number(adminUrl.port || 5432),
    database: name,
    user: reader,
    schema: "public",
    ssl: false,
    password,
  };
});

afterAll(async () => {
  await admin(adminUrl.pathname.slice(1), async (db) => {
    await db.query(`drop database if exists ${name} with (force)`);
    await db.query(`drop role if exists ${reader}`);
  });
});

const all = async (chunks: AsyncIterable<SourceRow[]>) => {
  const rows: SourceRow[] = [];
  const sizes: number[] = [];
  for await (const chunk of chunks) {
    sizes.push(chunk.length);
    rows.push(...chunk);
  }
  return { rows, sizes };
};

describe("a worker's reader of a Postgres data source", () => {
  test("describes columns by Postgres's own type name: an enum, a domain as its base, an array, the key", async () => {
    const read = openSourceReader("old-records", source);
    try {
      const [visits, keyless] = await read
        .describe(["visits", "keyless"])
        .then((tables) =>
          ["visits", "keyless"].map((one) => tables.find((table) => table.name === one)),
        );
      expect(visits?.key).toBe("id");
      expect(keyless?.key).toBeNull();
      const column = (named: string) => visits?.columns.find((one) => one.name === named);
      expect(column("amount")).toMatchObject({ type: "numeric", nullable: false });
      expect(column("local")).toMatchObject({ type: "timestamp", nullable: true });
      expect(column("state")).toMatchObject({ type: "order_state", typtype: "e" });
      expect(column("tries")).toMatchObject({ type: "int4", domain: "positive_int" });
      expect(column("tags")).toMatchObject({ type: "_text", category: "A" });
    } finally {
      await read.close();
    }
  });

  test("asks whether a source that is quiet is still there", async () => {
    const asks = vi.spyOn(Socket.prototype, "setKeepAlive");
    const read = openSourceReader("old-records", source);
    try {
      await read.describe(["visits"]);
      expect(asks.mock.calls).toEqual([[true, KEEP_ALIVE_MS]]);
    } finally {
      asks.mockRestore();
      await read.close();
    }
  });

  test("says about how many rows each table holds, from the catalog: none for one never analyzed (#672)", async () => {
    await admin(name, (db) => db.query("analyze visits"));
    const read = openSourceReader("old-records", source);
    try {
      const tables = await read.describe(["visits", "keyless"]);
      expect(tables.find((one) => one.name === "visits")?.rows).toBe(120);
      // Never analyzed: no figure, not a false zero.
      expect(tables.find((one) => one.name === "keyless")?.rows).toBeNull();
    } finally {
      await read.close();
    }
  });

  test("lists the schema's tables by name, a part at a time, with the size of each one's description (#607)", async () => {
    const read = openSourceReader("old-records", source);
    try {
      const every = await read.list({ most: 1000 });
      const names = every.map((table) => table.name);
      expect(names).toEqual([...names].sort());
      // Its size is about its description's, as JSON.
      const size = every.find((table) => table.name === "visits")?.size ?? 0;
      const json = JSON.stringify((await read.describe(["visits"]))[0]).length;
      expect(size).toBeGreaterThanOrEqual(json * 0.9);
      expect(size).toBeLessThanOrEqual(json * 1.2);
      const first = await read.list({ most: 1 });
      const rest = await read.list({ after: first[0]?.name as string, most: 1000 });
      expect([...first, ...rest]).toEqual(every);
    } finally {
      await read.close();
    }
  });

  test("reads every value as Postgres's text, whatever the worker's time zone, with the conversions it is given", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Madrid";
    const read = openSourceReader("old-records", source);
    try {
      const sample = await read.sample(
        "visits",
        [
          { name: "id" },
          { name: "at" },
          { name: "local", conversion: { zone: "UTC" } },
          { name: "day" },
          { name: "big" },
          { name: "amount" },
          { name: "state", conversion: "text" },
          { name: "tags", conversion: "json" },
          { name: "price", conversion: "numeric" },
        ],
        1,
      );
      expect(sample).toEqual([
        [
          "1",
          "2026-01-01 00:01:00.123456+00",
          "2026-01-01 08:30:00.5+00",
          "2026-03-05",
          "9007199254740993",
          "1.25",
          "open",
          '["a", "b"]',
          "12.50",
        ],
      ]);
    } finally {
      process.env.TZ = zone;
      await read.close();
    }
  });

  test("a read is one snapshot: rows changed during it are read as they were when it began", async () => {
    const read = openSourceReader("old-records", source);
    const changer = new pg.Client({
      connectionString: Object.assign(new URL(adminUrl), { pathname: `/${name}` }).toString(),
    });
    await changer.connect();
    try {
      const reading = read.read("visits", [{ name: "id" }, { name: "amount" }], { fetchRows: 50 });
      const rows: SourceRow[] = [];
      const sizes: number[] = [];
      for await (const chunk of reading.chunks) {
        sizes.push(chunk.length);
        rows.push(...chunk);
        // Between fetches another session moves amounts, deletes a row and adds one.
        if (sizes.length === 1) {
          await changer.query("update visits set amount = amount + 1000 where id > 60");
          await changer.query("delete from visits where id = 100");
          await changer.query("insert into visits (id, amount, at) values (999, 1, now())");
        }
      }
      expect(sizes).toEqual([50, 50, 20]);
      expect(rows).toHaveLength(120);
      expect(rows.find((row) => row[0] === "100")).toEqual(["100", "125.00"]);
      expect(rows.find((row) => row[0] === "999")).toBeUndefined();
      expect(reading.summary()).toMatchObject({ rows: 120, highMark: null });
    } finally {
      await changer.query("delete from visits where id = 999");
      await changer.query("update visits set amount = amount - 1000 where id > 60");
      await changer.query(
        "insert into visits (id, amount, at) values (100, 125, timestamptz '2026-01-01 01:40:00.123456+00')",
      );
      await changer.end();
      await read.close();
    }
  });

  test("past a watermark: only the rows after it, and the highest value of the same snapshot", async () => {
    const read = openSourceReader("old-records", source);
    try {
      const reading = read.read("visits", [{ name: "id" }], {
        past: { column: "id", after: "115" },
      });
      const { rows } = await all(reading.chunks);
      expect(rows).toEqual([["116"], ["117"], ["118"], ["119"], ["120"]]);
      expect(reading.summary()).toMatchObject({ rows: 5, highMark: "120" });
      expect(() => read.read("visits", [{ name: "id" }]).summary()).toThrow("has not ended");
    } finally {
      await read.close();
    }
  });

  test("an extract's window includes its lower bound, and a time without a zone is compared as the moment it is in its zone", async () => {
    const read = openSourceReader("old-records", source);
    try {
      const atBound = read.read("visits", [{ name: "id" }], {
        past: { column: "id", after: "118", included: true },
      });
      expect((await all(atBound.chunks)).rows).toEqual([["118"], ["119"], ["120"]]);
      // 08:30:00.5 in Los Angeles is 16:30:00.5 UTC: the bound is that moment, included.
      const zoned = (after: string) =>
        read.read("visits", [{ name: "id" }], {
          past: { column: "local", after, included: true, zone: "America/Los_Angeles" },
        });
      const at = zoned("2026-01-01 16:30:00.5+00");
      expect((await all(at.chunks)).rows.length).toBeGreaterThan(100);
      expect(at.summary().highMark).toBe("2026-01-01 16:30:00.5+00");
      const past = zoned("2026-01-01 16:30:00.6+00");
      expect((await all(past.chunks)).rows).toEqual([]);
    } finally {
      await read.close();
    }
  });

  test("a column gone or changed since the deploy ends the read before any row, with words to deploy again", async () => {
    const read = openSourceReader("old-records", source);
    try {
      const changed = read.read("visits", [{ name: "id" }], {
        expect: [
          { name: "id", type: "int8" },
          { name: "amount", type: "float8" },
        ],
      });
      await expect(all(changed.chunks)).rejects.toThrow(
        'The table visits of the data source "old-records", or one of its columns, is gone or changed since the last deploy. Deploy again to read its columns.',
      );
      const gone = read.read("nowhere", [{ name: "id" }]);
      await expect(all(gone.chunks)).rejects.toThrow("is gone or changed since the last deploy");
      // The connection is usable again after a read that failed.
      expect(await read.sample("visits", [{ name: "id" }], 1)).toEqual([["1"]]);
    } finally {
      await read.close();
    }
  });

  test("a kind of database this worker has no reader for is refused in words that name it", () => {
    // MySQL (#590) and SQL Server (#591) are read: a kind a later release adds stands for one this
    // worker does not.
    const served = {
      connector: "oracle",
      host: "db",
      port: 1521,
      database: "ledger",
      user: "reader",
    } as unknown as Parameters<typeof openSourceReader>[1];
    expect(() => openSourceReader("vetsupply", served)).toThrow(
      /^This worker does not read .* data sources, so it cannot read "vetsupply"\. Run a worker of a release that reads /,
    );
  });

  test("a column is compared in the platform's terms: the same column type and conversion pass (#606)", async () => {
    const read = openSourceReader("old-records", source);
    try {
      // The deploy read `id` as int4 and `doc` as json: each is the same column type now (int8,
      // jsonb), with the same conversion, so the read goes on.
      const same = read.read("visits", [{ name: "id" }], {
        expect: [
          { name: "id", type: "int4", column: "integer", conversion: null },
          { name: "doc", type: "json", column: "json", conversion: null },
          { name: "local", type: "timestamp", column: "timestamp", conversion: "zone" },
        ],
      });
      expect((await all(same.chunks)).rows).toHaveLength(120);
      // `amount` was varchar (text) when deployed, and is numeric (number) now.
      const retyped = read.read("visits", [{ name: "id" }], {
        expect: [{ name: "amount", type: "varchar", column: "text", conversion: null }],
      });
      await expect(all(retyped.chunks)).rejects.toThrow("is gone or changed since the last deploy");
      // `at` was a time without a zone, read in one; it is timestamptz now, read as it is.
      const zoned = read.read("visits", [{ name: "at" }], {
        expect: [{ name: "at", type: "timestamp", column: "timestamp", conversion: "zone" }],
      });
      await expect(all(zoned.chunks)).rejects.toThrow("is gone or changed since the last deploy");
    } finally {
      await read.close();
    }
  });

  test("what the source refuses is said in the same words the control plane uses", async () => {
    const wrong = openSourceReader("old-records", { ...source, password: "not-it" });
    await expect(wrong.describe()).rejects.toThrow(
      'The data source "old-records" refused the user name or password.',
    );
    const missing = openSourceReader("old-records", { ...source, database: `${name}_gone` });
    await expect(missing.describe()).rejects.toThrow(
      'The data source "old-records" has no database by that name.',
    );
    const closed = openSourceReader("old-records", { ...source, host: "127.0.0.1", port: 1 });
    await expect(closed.describe()).rejects.toThrow(
      'The data source "old-records" could not be reached at 127.0.0.1, port 1. Check its address.',
    );
  });

  test("its session cannot write, and the source sees it by name", async () => {
    const read = openSourceReader("old-records", source);
    try {
      await read.describe();
      const seen = await admin(name, (db) =>
        db.query<{ n: string }>(
          "select count(*)::text as n from pg_stat_activity where application_name = 'volvel-extract' and datname = $1",
          [name],
        ),
      );
      expect(seen.rows[0]?.n).toBe("1");
    } finally {
      await read.close();
    }
  });
});

describe("a managed worker reaches a private source only where it is allowed (decision 0018 §4)", () => {
  test("on the worker host, a private address outside WORKER_SOURCE_ALLOW is refused in words that say who can allow it", async () => {
    const read = openSourceReader(
      "old-records",
      { ...source, host: "10.99.0.1" },
      { allowance: { allow: "10.20.0.0/16", setting: "WORKER_SOURCE_ALLOW" } },
    );
    await expect(read.describe()).rejects.toThrow(
      'The data source "old-records" is at 10.99.0.1, a private address the worker host does not let workers reach. An operator can allow it with WORKER_SOURCE_ALLOW.',
    );
  });

  test("a name that resolves to a private address is refused the same way, naming the host, not the address", async () => {
    const read = openSourceReader(
      "old-records",
      { ...source, host: "localhost" },
      { allowance: { allow: "", setting: "WORKER_SOURCE_ALLOW" } },
    );
    const error = await read.describe().catch((caught: Error) => caught);
    expect((error as Error).message).toContain("is at localhost, a private address");
    expect((error as Error).message).not.toContain("127.0.0.1");
  });

  test("loopback is never opened on the worker host, even when listed", async () => {
    const read = openSourceReader("old-records", source, {
      allowance: { allow: "127.0.0.0/8, ::1/128, localhost", setting: "WORKER_SOURCE_ALLOW" },
    });
    await expect(read.describe()).rejects.toThrow(
      "An operator can allow it with WORKER_SOURCE_ALLOW.",
    );
  });

  test("beside the control plane, the instance's EGRESS_ALLOW is the list, as for the control plane's own reads", async () => {
    const refused = openSourceReader("old-records", source, {
      allowance: { allow: "", setting: "EGRESS_ALLOW" },
    });
    await expect(refused.describe()).rejects.toThrow("An operator can allow it with EGRESS_ALLOW.");
    const allowed = openSourceReader("old-records", source, {
      allowance: { allow: "127.0.0.0/8,::1/128,localhost", setting: "EGRESS_ALLOW" },
    });
    try {
      expect((await allowed.describe(["keyless"]))[0]?.name).toBe("keyless");
    } finally {
      await allowed.close();
    }
  });
});
