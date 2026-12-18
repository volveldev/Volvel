import { sql } from "kysely";
import { describe, expect, test, vi } from "vitest";
import { openExternalMysql } from "./external-mysql.js";

/** A stand-in for `mysql2`'s pool: its connections refuse the session's settings. */
const used: string[] = [];
const destroyed: number[] = [];
vi.mock("mysql2", async () => {
  const { EventEmitter } = await import("node:events");
  let made = 0;
  const createPool = () => {
    const pool = new EventEmitter() as InstanceType<typeof EventEmitter> & Record<string, unknown>;
    pool.getConnection = (callback: (error: unknown, connection: unknown) => void) => {
      made += 1;
      const id = made;
      const connection = Object.assign(new EventEmitter(), {
        threadId: id,
        config: {},
        query(sqlText: string, values: unknown, done?: (error: unknown, rows?: unknown) => void) {
          const callback = (typeof values === "function" ? values : done) as (
            error: unknown,
            rows?: unknown,
          ) => void;
          used.push(sqlText);
          if (/^set session/.test(sqlText)) {
            callback(Object.assign(new Error("Access denied"), { errno: 1227 }));
          } else callback(null, [{ one: 1 }]);
          return {};
        },
        release() {},
        destroy() {
          destroyed.push(id);
        },
      });
      pool.emit("connection", connection);
      callback(null, connection);
    };
    pool.end = (callback: (error: unknown) => void) => callback(null);
    return pool;
  };
  return { default: { createPool }, createPool };
});

describe("a MySQL source", () => {
  test("a MySQL connection whose session settings fail is not used", async () => {
    const db = openExternalMysql({
      host: "db.example.com",
      port: 3306,
      database: "shop",
      user: "reader",
      tls: "verify",
    });
    try {
      await expect(sql`select 1 as one`.execute(db)).rejects.toThrow("Access denied");
      // Its settings were asked for, refused, and nothing was read on it: it was closed.
      expect(used.filter((one) => !/^set session/.test(one))).toEqual([]);
      expect(destroyed).toEqual([1]);
    } finally {
      await db.destroy();
    }
  });
});
