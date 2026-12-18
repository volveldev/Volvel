import { readFileSync } from "node:fs";
import { deparse, parse } from "pgsql-parser";
import { describe, expect, test } from "vitest";
import { ALLOWED_FUNCTIONS } from "./allowed.js";
import { checkQuery, holdQuery, QueryRefused, writtenAgain } from "./parse.js";

/**
 * What runs is the text `checkQuery` writes again from the tree it checked. These say that the
 * text is read by Postgres as that same tree: alone, and where the platform's own SQL holds it.
 */

const scope = { schema: "q_w1", tables: new Set(["loans", "devices", "lending/requests"]) };
const check = (sql: string) => checkQuery(sql, scope);
const refused = async (sql: string): Promise<QueryRefused> => {
  try {
    await check(sql);
  } catch (error) {
    if (error instanceof QueryRefused) return error;
    throw error;
  }
  throw new Error(`was allowed: ${sql}`);
};

const PLACES = new Set([
  "location",
  "stmt_location",
  "stmt_len",
  "list_start",
  "list_end",
  "rexpr_list_start",
  "rexpr_list_end",
  "name_location",
]);
/** A tree without the places in the text, its keys in order. */
const shape = (value: unknown): string =>
  JSON.stringify(value, (_, held) =>
    typeof held === "object" && held !== null && !Array.isArray(held)
      ? Object.fromEntries(
          Object.keys(held)
            .filter((key) => !PLACES.has(key))
            .sort()
            .map((key) => [key, held[key]]),
        )
      : held,
  );
type Tree = { stmts?: { stmt?: Record<string, unknown> }[] };
const statements = async (sql: string) => ((await parse(sql)) as Tree).stmts ?? [];

/** Every node of a tree with the given kind. */
function* nodes(tree: unknown, kind: string): Generator<Record<string, unknown>> {
  if (Array.isArray(tree)) {
    for (const one of tree) yield* nodes(one, kind);
  } else if (typeof tree === "object" && tree !== null) {
    for (const [key, value] of Object.entries(tree)) {
      if (key === kind) yield value as Record<string, unknown>;
      yield* nodes(value, kind);
    }
  }
}

/**
 * What a query that was let through runs as: one SELECT, reading only the workspace's views and
 * the functions on the list, that reads again as the same tree, alone and in brackets.
 */
async function runsAsChecked(sql: string): Promise<void> {
  const alone = await statements(sql);
  expect(alone, sql).toHaveLength(1);
  const select = alone[0]?.stmt;
  expect(Object.keys(select ?? {}), sql).toEqual(["SelectStmt"]);
  const defined = new Set([...nodes(alone, "CommonTableExpr")].map((one) => one.ctename));
  for (const range of nodes(alone, "RangeVar")) {
    expect(
      range.schemaname === "q_w1" || (range.schemaname === undefined && defined.has(range.relname)),
      `${sql} reads ${String(range.schemaname)}.${String(range.relname)}`,
    ).toBe(true);
  }
  for (const call of nodes(alone, "FuncCall")) {
    const names = (call.funcname as { String: { sval: string } }[]).map((one) => one.String.sval);
    expect(
      (names.length === 1 || names[0] === "pg_catalog") &&
        ALLOWED_FUNCTIONS.has(names.at(-1) as string),
      `${sql} calls ${names.join(".")}`,
    ).toBe(true);
  }
  // Written again, it is the same text: what Postgres reads is what was written.
  expect(await deparse((await parse(sql)) as Parameters<typeof deparse>[0]), sql).toBe(sql);
  const held = await statements(`select * from (${sql}) as vx_q`);
  expect(held, sql).toHaveLength(1);
  const subquery = [...nodes(held, "RangeSubselect")][0]?.subquery;
  expect(shape(subquery), sql).toBe(shape(select));
}

describe("a query runs as the text that was checked", () => {
  test("a WITH query's name that holds SQL is refused, and runs as nothing", async () => {
    const error = await refused(
      `with "a AS (SELECT 1 AS z) SELECT z::text FROM a /*" as (select 1 as item) select '*/ --'`,
    );
    expect(error.message).toMatch(/A WITH query's name is written with lower-case letters/);
    expect(error.line).toBe(1);
  });

  test("a window's name that holds SQL is refused, and so is never put in the platform's SQL", async () => {
    const name = "w AS ()) vx_q, (SELECT 2) s offset 0 limit 1) a) b--";
    const error = await refused(`select 1 as n from loans window "${name}" as ()`);
    expect(error.message).toMatch(/A window's name is written with lower-case letters/);
  });

  // Each place pgsql-deparser writes a name as it is, without quotes. A name there is plain, or
  // the query is refused, with what to write.
  const ODD = '"x y)--"';
  const PLAIN: [string, string, string, RegExp][] = [
    [
      "a WITH query's name",
      `with ${ODD} as (select 1 as n) select n from ${ODD}`,
      "with r as (select 1 as n) select n from r",
      /A WITH query's name/,
    ],
    [
      "a MATERIALIZED WITH query's name",
      `with ${ODD} as materialized (select 1 as n) select 1`,
      "with r as materialized (select 1 as n) select n from r",
      /A WITH query's name/,
    ],
    [
      "a name in WINDOW",
      `select 1 from loans window ${ODD} as ()`,
      "select rank() over w from loans window w as (order by id)",
      /A window's name/,
    ],
    [
      "a window named in OVER",
      `select count(*) over ${ODD} from loans window ${ODD} as ()`,
      "select count(*) over w from loans window w as ()",
      /A window's name/,
    ],
    [
      "a window a window is made from",
      `select count(*) over (${ODD} order by id) from loans window ${ODD} as (partition by fee)`,
      "select count(*) over (w order by id) from loans window w as (partition by fee)",
      /A window's name/,
    ],
    [
      "a join's name",
      `select 1 from (loans join devices on true) as ${ODD}`,
      "select j.id from (loans join devices using (id)) as j",
      /A join's name/,
    ],
    [
      "the name of a join's USING",
      `select 1 from loans join devices using (id) as ${ODD}`,
      "select u.id from loans join devices using (id) as u",
      /A join's name/,
    ],
    [
      "an argument's name",
      `select make_interval(${ODD} => 1)`,
      "select make_interval(days => 1)",
      /An argument's name/,
    ],
  ];
  for (const [place, odd, plain, said] of PLAIN) {
    test(`${place} is a plain name`, async () => {
      expect((await refused(odd)).message, odd).toMatch(said);
      await runsAsChecked((await check(plain)).sql);
    });
  }

  test("a type named after pg_catalog is named as Postgres names it", async () => {
    expect((await refused(`select 1::pg_catalog."INT4"`)).message).toMatch(/may not be cast to/);
    expect((await refused(`select 1::"INT4"`)).message).toMatch(/may not be cast to/);
    await runsAsChecked((await check("select 1::pg_catalog.int4, 2::int, '3'::text")).sql);
  });

  // pgsql-parser 18.4.9 wrote these names without their quotes, so they were refused. Since 18.4.11
  // it keeps the quotes. Should a writer drop them again, the text no longer reads as the tree that
  // was checked, and the query is refused (`keywordAsName`), never run.
  test("a keyword as a name keeps its quotes when the query is written again", async () => {
    for (const sql of [
      `with "select" as (select 1 as n) select n from "select"`,
      `select 1 from loans window "order" as ()`,
      `select make_interval("from" => 1)`,
    ]) {
      await runsAsChecked((await check(sql)).sql);
    }
  });

  test("a name that is not a word of SQL, but that does not read the same written again, is refused as that", async () => {
    // `int` may name a WITH query, so it is not refused as a word of SQL; as an argument's name
    // it does not read again.
    const message = (await refused('select make_interval("int" => 1)')).message;
    expect(message).toMatch(/does not read the same once it is written again/);
    expect(message).not.toMatch(/is a word of SQL/);
  });

  test("names written in quotes may hold anything, and read again as they were", async () => {
    for (const sql of [
      `select 1 as ${ODD}`,
      `select ${ODD}.id from loans as ${ODD}`,
      `select l.id from loans as l(${ODD})`,
      `with r(${ODD}) as (select 1) select * from r`,
      `select * from (select 1) as ${ODD}`,
      `select * from (values (1)) as v(${ODD})`,
      `select ${ODD} from unnest(array[1]) as ${ODD}`,
      `select u.${ODD} from unnest(array[1]) as u(${ODD})`,
      `select r.${ODD} from jsonb_to_record('{}') as r(${ODD} text)`,
      `select * from loans join devices using (id)`,
      `select * from (loans join devices on true) as j(${ODD})`,
      `select 'a' collate ${ODD}`,
      `select 'a' collate pg_catalog.${ODD}`,
      `select r.a from jsonb_to_record('{}') as r(a text collate ${ODD})`,
      `select 'it''s', E'a\\\\b', U&'d\\0061t', $$x$$, $q$y$q$`,
    ]) {
      await runsAsChecked((await check(sql)).sql);
    }
  });

  test("every query the checker lets through, of a set of many, runs as it was checked", async () => {
    const queries = JSON.parse(
      readFileSync(new URL("../test/queries.json", import.meta.url), "utf8"),
    ) as string[];
    let allowed = 0;
    for (const sql of queries) {
      let written: string;
      try {
        written = (await check(sql)).sql;
      } catch (error) {
        if (!(error instanceof QueryRefused)) throw error;
        const { line, column } = error;
        expect(line === undefined || line >= 1, sql).toBe(true);
        expect(column === undefined || column >= 1, sql).toBe(true);
        continue;
      }
      allowed += 1;
      await runsAsChecked(written);
    }
    expect(allowed).toBeGreaterThan(20);
  });
});

describe("a query's own end", () => {
  test("a semicolon, spaces or a comment at the end are no part of what runs", async () => {
    // Written again as parsed, `select 1;` is `SELECT 1;`: the semicolon is left out.
    expect((await check("select 1;")).sql).toBe("SELECT 1");
    for (const sql of [
      "select id from loans;",
      "select id from loans;  \n",
      "select id from loans -- the loans",
      "select id from loans /* the loans */",
      "select id from loans; -- the loans",
    ]) {
      const checked = await check(sql);
      expect(checked.sql, sql).toBe("SELECT id\nFROM q_w1.loans");
      await runsAsChecked(checked.sql);
    }
  });

  test("written again, a query names its tables as it named them, and keeps nothing of its comments", async () => {
    const text = 'select l.id from "lending/requests" l join loans using (id) -- note';
    const written = await writtenAgain(text);
    // An object, not a string: it is checked again, never run as it is.
    expect(typeof written).toBe("object");
    expect(written.toCheckAgain).not.toContain("--");
    expect(written.toCheckAgain).not.toContain("q_w1");
    expect(written.toCheckAgain).toContain('"lending/requests"');
    // Held in the platform's SQL, it is the whole of the query, and what follows it is read.
    const held = await holdQuery(written, (query) => `select count(*) from (${query}) as vx_c`);
    await expect(checkQuery(held, scope)).resolves.toMatchObject({
      tables: ["lending/requests", "loans"],
    });
    // Nothing that runs a string takes it as it is.
    const runs = (sql: string) => sql;
    // @ts-expect-error SQL to check again is not text to run.
    expect(() => runs(held).trim()).toThrow();
  });
});

describe("holdQuery", () => {
  const around = (query: string) =>
    `select row_to_json(vx_q)::text as r from (${query}) as vx_q limit 2`;

  test("gives the platform's SQL with the query in its place, read whole", async () => {
    const { sql } = await check("select id from loans where fee > $1 order by id");
    expect(await holdQuery(sql, around)).toBe(around(sql));
    const within = (query: string) => `with this as (${query}) select count(*) from this`;
    expect(await holdQuery(sql, within)).toBe(within(sql));
  });

  test("refuses a text that is read as more than the query where it is put", async () => {
    for (const sql of [
      "select 1) as vx_q, (select 2",
      "select 1 as n --",
      "select 1 as n /*",
      "select 1; select 2",
      "select 1 as n) as vx_q limit 2 --",
      "",
    ]) {
      await expect(holdQuery(sql, around), sql).rejects.toThrow(/does not end where its text ends/);
    }
  });

  test("refuses a comment at the query's end that would hide the SQL after it, though what is left still reads", async () => {
    // Alone the query reads, and so does the whole: but the comment takes what follows it.
    const sql = "select 1 as n -- the rest";
    for (const tail of [
      (query: string) => `insert into vx_t ${query} returning *`,
      (query: string) => `create table vx_t as ${query} with no data`,
    ]) {
      await expect(holdQuery(sql, tail), tail(sql)).rejects.toThrow(
        /does not end where its text ends/,
      );
    }
  });

  test("refuses SQL around the query that is not SQL without it, in words", async () => {
    const { sql } = await check("select 1 as n");
    await expect(holdQuery(sql, (query) => `select * from (${query}`)).rejects.toBeInstanceOf(
      QueryRefused,
    );
    // SQL written one way for one query and another way for another is not held either.
    const changing = (query: string) =>
      query.includes("vx_held_query") ? "select (" : `select * from (${query}) as vx_q`;
    await expect(holdQuery(sql, changing)).rejects.toBeInstanceOf(QueryRefused);
  });

  test("refuses SQL around the query that does not hold it in one place", async () => {
    const { sql } = await check("select 1 as n");
    await expect(holdQuery(sql, () => "select 1")).rejects.toBeInstanceOf(QueryRefused);
    await expect(
      holdQuery(sql, (query) => `select * from (${query}) a, (${query}) b`),
    ).rejects.toBeInstanceOf(QueryRefused);
  });
});
