import { describe, expect, test, vi } from "vitest";
import { checkQuery, QueryRefused } from "./parse.js";

/**
 * pgsql-parser 18.4.9 wrote a word of SQL that names a WITH query, a window or an argument without
 * its quotes. 18.4.11 keeps them. Here the writer drops them again, as 18.4.9 did: the text then
 * does not read as the tree that was checked, and the query is refused and says which name to
 * change.
 */
vi.mock("pgsql-parser", async (actual) => {
  const parser = await actual<typeof import("pgsql-parser")>();
  return {
    ...parser,
    deparse: async (...args: Parameters<typeof parser.deparse>) =>
      (await parser.deparse(...args)).replace(/"(select|order|from|int)"/g, "$1"),
  };
});

const scope = { schema: "q_w1", tables: new Set(["loans"]) };
const refused = async (sql: string): Promise<QueryRefused> => {
  try {
    await checkQuery(sql, scope);
  } catch (error) {
    if (error instanceof QueryRefused) return error;
    throw error;
  }
  throw new Error(`was allowed: ${sql}`);
};

describe("a writer that drops the quotes of a keyword used as a name", () => {
  test("the query is refused, and the message names the word", async () => {
    const queries: [sql: string, name: string][] = [
      [`with "select" as (select 1 as n) select n from "select"`, "select"],
      [`select 1 from loans window "order" as ()`, "order"],
      [`select make_interval("from" => 1)`, "from"],
    ];
    for (const [sql, name] of queries) {
      expect((await refused(sql)).message, sql).toBe(
        `"${name}" is a word of SQL, so Postgres does not read it as a name in this place. Use another name, such as ${name}_1.`,
      );
    }
  });

  test("a name that is not a word of SQL, but that does not read the same written again, is refused as that", async () => {
    // `int` may name a WITH query, so it is not refused as a word of SQL; as an argument's name
    // it does not read again.
    const message = (await refused('select make_interval("int" => 1)')).message;
    expect(message).toMatch(/does not read the same once it is written again/);
    expect(message).not.toMatch(/is a word of SQL/);
  });

  test("a query whose names keep their meaning still runs", async () => {
    const { sql } = await checkQuery(`with recent as (select 1 as n) select n from recent`, scope);
    expect(sql).toMatch(/recent/);
  });
});
