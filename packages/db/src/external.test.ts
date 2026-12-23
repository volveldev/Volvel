import { randomBytes } from "node:crypto";
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openExternalPostgres } from "./external.js";

/** The instance's own reads of a Postgres source, whatever its settings and what is in front of it. */
const url = new URL(
  process.env.TEST_DATABASE_URL ?? "postgres://platform:platform@localhost:54329/platform",
);
const name = `test_external_${randomBytes(6).toString("hex")}`;
const admin = new pg.Client({ connectionString: url.toString() });

const sockets = new Set<Socket>();
let pooler: Server;

/**
 * A stand-in for a pooler: as PgBouncer does, it refuses a connection whose startup message
 * carries `options`, and passes every other on.
 */
function refusingPooler(): Server {
  return createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("data", (sent) => {
      const first = Buffer.from(sent as Buffer);
      // Its length, its protocol version, then names and values, each ended by a zero byte.
      if (first.subarray(8).toString("utf8").split("\0").includes("options")) {
        const body = Buffer.from(
          "SFATAL\0C08P01\0Munsupported startup parameter: options\0\0",
          "utf8",
        );
        const head = Buffer.alloc(5);
        head.write("E");
        head.writeInt32BE(body.length + 4, 1);
        socket.end(Buffer.concat([head, body]));
        return;
      }
      const server = connect(Number(url.port || 5432), url.hostname);
      sockets.add(server);
      server.on("error", () => socket.destroy());
      server.write(first);
      socket.pipe(server).pipe(socket);
    });
  });
}

beforeAll(async () => {
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.query(`alter database ${name} set datestyle = 'SQL, DMY'`);
  await admin.query(`alter database ${name} set intervalstyle = 'iso_8601'`);
  await admin.query(`alter database ${name} set extra_float_digits = 0`);
  await admin.query(`alter database ${name} set timezone = 'Asia/Kolkata'`);
  pooler = refusingPooler();
  await new Promise<void>((resolve) => pooler.listen(0, "127.0.0.1", resolve));
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => pooler.close(resolve));
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
});

const opened = (at: { host: string; port: number }) =>
  openExternalPostgres({
    ...at,
    database: name,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  });

describe("a Postgres source the instance reads", () => {
  test.each(["directly", "through a pooler that refuses startup options"])(
    "gives each value as it is, whatever the database is set to, %s",
    async (how) => {
      const db = opened(
        how === "directly"
          ? { host: url.hostname, port: Number(url.port || 5432) }
          : { host: "127.0.0.1", port: (pooler.address() as AddressInfo).port },
      );
      try {
        const { rows } = await sql<Record<string, unknown>>`
          select '2026-03-04 10:00:00+00'::timestamptz as at, '2026-03-04'::date::text as day,
            '1 day 02:00'::interval::text as span, 16777216::real as r,
            0.1::float8 + 0.2 as d, current_setting('statement_timeout') as cut`.execute(db);
        expect(rows).toEqual([
          {
            at: new Date("2026-03-04T10:00:00Z"),
            day: "2026-03-04",
            span: "1 day 02:00:00",
            r: 16777216,
            d: 0.30000000000000004,
            cut: "15s",
          },
        ]);
      } finally {
        await db.destroy();
      }
    },
  );

  test("a `real` is given back by its shortest text, as an older Postgres does not write it", async () => {
    const db = openExternalPostgres({
      host: url.hostname,
      port: Number(url.port || 5432),
      database: name,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      real: (text) => (text === "0.1" ? "0.25" : text),
    });
    try {
      const { rows } = await sql`select 0.1::real as r, 0.1::float8 as d`.execute(db);
      expect(rows).toEqual([{ r: 0.25, d: 0.1 }]);
    } finally {
      await db.destroy();
    }
  });

  test("a row's `real` and its JSON each have their own reader", async () => {
    const db = openExternalPostgres({
      host: url.hostname,
      port: Number(url.port || 5432),
      database: name,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      real: (text) => (text === "0.1" ? "0.25" : text),
      readJson: (text) => ({ text }),
    });
    try {
      const { rows } = await sql`
        select 0.1::real as r, '{"id": 1234567890123456789}'::jsonb as doc, '[1]'::json as plain,
          12 as n`.execute(db);
      expect(rows).toEqual([
        { r: 0.25, doc: { text: '{"id": 1234567890123456789}' }, plain: { text: "[1]" }, n: 12 },
      ]);
    } finally {
      await db.destroy();
    }
  });
});
