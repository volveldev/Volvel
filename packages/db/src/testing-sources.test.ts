import mysql from "mysql2/promise";
import { Connection, Request } from "tedious";
import { describe, expect, test } from "vitest";
import { createTestMssql, createTestMysql } from "./testing-sources.js";

/**
 * The helpers on the real engines (#586): a throwaway database, a table made and read back, and a
 * login that may read it and nothing more. Skipped where neither engine runs; CI's job "Unit
 * tests against MySQL and SQL Server" runs them.
 */
describe("a throwaway MySQL database", () => {
  test("is made, takes a table, is read back by its read-only login, and is dropped", async (context) => {
    const db = await createTestMysql(context);
    const connect = (user: string, password: string, database?: string) =>
      mysql.createConnection({
        host: db.host,
        port: db.port,
        user,
        password,
        ...(database ? { database } : {}),
        ssl: { rejectUnauthorized: false },
      });
    try {
      await db.query(
        "create table pets (id int primary key, name varchar(40) not null); insert into pets values (1, 'Biscuit'), (2, 'Pepper')",
      );
      expect(await db.query("select id, name from pets order by id")).toEqual([
        { id: 1, name: "Biscuit" },
        { id: 2, name: "Pepper" },
      ]);

      const reader = await connect(db.readUser, db.readPassword, db.database);
      try {
        const [rows] = await reader.query("select name from pets where id = 2");
        expect(rows).toEqual([{ name: "Pepper" }]);
        await expect(reader.query("insert into pets values (3, 'Mo')")).rejects.toThrow(/denied/i);
      } finally {
        await reader.end();
      }
    } finally {
      await db.drop();
    }

    const admin = await connect(db.user, db.password);
    try {
      const [left] = await admin.query(
        "select (select count(*) from information_schema.schemata where schema_name = ?) as dbs, (select count(*) from mysql.user where user = ?) as users",
        [db.database, db.readUser],
      );
      expect(left).toEqual([{ dbs: 0, users: 0 }]);
    } finally {
      await admin.end();
    }
  });
});

describe("a throwaway SQL Server database", () => {
  test("is made with snapshot isolation, takes a table, is read back by its read-only login, and is dropped", async (context) => {
    const db = await createTestMssql(context);
    try {
      expect(db.snapshot).toBe(true);
      await db.query(
        "CREATE TABLE lab_results (id int PRIMARY KEY, test nvarchar(40) NOT NULL); INSERT INTO lab_results VALUES (1, N'CBC'), (2, N'Urinalysis')",
      );
      expect(await db.query("SELECT id, test FROM lab_results ORDER BY id")).toEqual([
        { id: 1, test: "CBC" },
        { id: 2, test: "Urinalysis" },
      ]);
      expect(
        await db.query(
          `SELECT snapshot_isolation_state AS state FROM sys.databases WHERE name = DB_NAME()`,
        ),
      ).toEqual([{ state: 1 }]);
    } finally {
      await db.drop();
    }
  });

  test("its read-only login reads and may not write", async (context) => {
    const db = await createTestMssql(context);
    try {
      await db.query("CREATE TABLE t (id int); INSERT INTO t VALUES (7)");
      const reader = await new Promise<Connection>((resolve, reject) => {
        const connection = new Connection({
          server: db.host,
          authentication: {
            type: "default",
            options: { userName: db.readUser, password: db.readPassword },
          },
          options: {
            port: db.port,
            database: db.database,
            encrypt: true,
            trustServerCertificate: true,
          },
        });
        connection.connect((error) => (error ? reject(error) : resolve(connection)));
      });
      const run = (sql: string) =>
        new Promise<unknown[]>((resolve, reject) => {
          const rows: unknown[] = [];
          const request = new Request(sql, (error) => (error ? reject(error) : resolve(rows)));
          request.on("row", (columns) => rows.push(columns[0]?.value));
          reader.execSql(request);
        });
      try {
        expect(await run("SELECT id FROM t")).toEqual([7]);
        await expect(run("INSERT INTO t VALUES (8)")).rejects.toThrow(/denied/i);
      } finally {
        reader.close();
      }
    } finally {
      await db.drop();
    }
  });

  test("can be made without snapshot isolation", async (context) => {
    const db = await createTestMssql(context, { snapshot: false });
    try {
      expect(db.snapshot).toBe(false);
      expect(
        await db.query(
          `SELECT snapshot_isolation_state AS state FROM sys.databases WHERE name = DB_NAME()`,
        ),
      ).toEqual([{ state: 0 }]);
    } finally {
      await db.drop();
    }
  });
});
