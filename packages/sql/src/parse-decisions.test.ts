// Each test here fails when one decision of the checker is changed: the cases mutation testing
// found no test for (issue #446, `pnpm mutation --module sql-checker`).
import { describe, expect, test } from "vitest";
import { checkQuery, QueryRefused } from "./parse.js";

const scope = { schema: "q_w1", tables: new Set(["loans", "devices"]) };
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

describe("a refusal", () => {
  test("is a QueryRefused, and says whether its words quote the SQL", async () => {
    const error = await refused("select pg_sleep(1)");
    expect(error.name).toBe("QueryRefused");
    expect(error.verbatim).toBe(true);
    expect((await refused("select 1::regclass")).verbatim).toBe(true);
    expect((await refused("select from where")).verbatim).toBe(true);
    // A refusal in the checker's own words does not quote.
    const own = await refused("select 1; select 2");
    expect(own.verbatim).toBeUndefined();
    expect(own.message).toBe("One query at a time: this holds several.");
  });

  test("a text with no statement in it is no query", async () => {
    expect((await refused("-- only a comment")).message).toBe("There is no query.");
    expect((await refused(";")).message).toBe("There is no query.");
    expect((await refused("   ")).message).toBe("There is no query.");
  });

  test("a node the checker does not know is named in words", async () => {
    expect(
      (await refused(`select * from xmltable('/a' passing '<a/>' columns x int)`)).message,
    ).toBe("Range Table Func is not supported in a query.");
    expect((await refused("select * from loans tablesample system (10)")).message).toBe(
      "TABLESAMPLE is not supported.",
    );
  });
});

describe("names with a schema", () => {
  test("a function is Postgres's own when it names a schema, and never has more than one", async () => {
    await check("select pg_catalog.lower('A')");
    for (const sql of [
      "select public.lower('A')",
      "select x.pg_catalog.lower('A')",
      "select pg_catalog.pg_catalog.lower('A')",
    ]) {
      expect((await refused(sql)).message, sql).toBe("A function may not be named with a schema.");
    }
  });

  test("a type is Postgres's own when it names a schema, and never has more than one", async () => {
    await check("select 1::pg_catalog.int4");
    for (const sql of ["select 1::public.int4", "select 1::x.pg_catalog.int4"]) {
      expect((await refused(sql)).message, sql).toBe("A type may not be named with a schema.");
    }
  });
});

describe("system columns", () => {
  test("are refused in any case, with the name as written", async () => {
    expect((await refused("select XMIN from loans")).message).toBe(
      '"xmin" is a system column, which a query may not read.',
    );
    expect((await refused('select "CTID" from loans')).message).toBe(
      '"CTID" is a system column, which a query may not read.',
    );
    expect((await refused("select l.cmax from loans l")).message).toMatch(/system column/);
  });
});

describe("a function's name after a value or a table", () => {
  test("a column alone may have the name of a function the list leaves out", async () => {
    await check("select row_to_json, pg_typeof from loans");
  });

  test("a name after an index is refused, as after a value", async () => {
    expect((await refused("select (array[note])[1].pg_typeof from loans")).message).toMatch(
      /A name after a value in brackets/,
    );
  });
});

describe("the columns of a function in FROM", () => {
  test("a column list replaces the columns the function names itself", async () => {
    await check("select e.k from jsonb_each('{}') as e(k, v)");
    expect((await refused("select e.key from jsonb_each('{}') as e(k, v)")).message).toContain(
      "is a function in FROM",
    );
  });

  test("ordinality is a column only WITH ORDINALITY", async () => {
    await check("select s.ordinality from unnest(array['x']) with ordinality s");
    expect((await refused("select s.ordinality from unnest(array['x']) s")).message).toContain(
      "is a function in FROM",
    );
    // With a column list, the list names it.
    expect(
      (await refused("select s.ordinality from unnest(array['x']) with ordinality as s(v, n)"))
        .message,
    ).toContain("is a function in FROM");
  });

  test("a name given to two functions keeps the columns both have", async () => {
    await check(
      "select (select u.value from jsonb_each('{}') u), (select u.value from jsonb_array_elements('[]') u)",
    );
    expect(
      (
        await refused(
          "select (select u.key from jsonb_each('{}') u), (select 1 from jsonb_array_elements('[]') u)",
        )
      ).message,
    ).toContain("is a function in FROM");
  });

  test("the columns of a column definition list are the function's", async () => {
    await check("select t.a, t.b from jsonb_to_recordset('[]') as t(a text, b int)");
    expect(
      (await refused("select t.c from jsonb_to_recordset('[]') as t(a text, b int)")).message,
    ).toContain("is a function in FROM");
  });
});

describe("what a query may hold", () => {
  test("each kind of expression a reading query needs is allowed", async () => {
    for (const sql of [
      "select id from loans where open is true",
      "select greatest(1, 2), least(1, 2)",
      "select nullif(note, '') from loans",
      "select make_interval(days => 1)",
      "select note, count(*) from loans group by rollup (note)",
      "select s.a from (select 1 as a) s",
      "select 1.5, true, B'101'",
      "select 1 union select 2",
      "select * from loans l join devices d using (id) as j",
    ]) {
      expect((await check(sql)).sql, sql).toMatch(/^SELECT|^\(?SELECT/);
    }
  });

  test("SEARCH and CYCLE in a WITH query are refused, each in its words", async () => {
    const recursive = "with recursive t(n) as (select 1 union all select n + 1 from t where n < 3)";
    expect(
      (await refused(`${recursive} search depth first by n set o select * from t`)).message,
    ).toBe("SEARCH is not supported in a WITH query.");
    expect(
      (await refused(`${recursive} cycle n set seen using path select * from t`)).message,
    ).toBe("CYCLE is not supported in a WITH query.");
    expect((await refused("select * into t2 from loans")).message).toBe(
      "SELECT … INTO makes a table. A query only reads.",
    );
    expect((await refused("select * from loans for share")).message).toBe(
      "FOR UPDATE and FOR SHARE lock rows. A query only reads.",
    );
  });

  test("every system column is refused", async () => {
    for (const column of ["ctid", "xmin", "xmax", "cmin", "cmax", "tableoid"]) {
      expect((await refused(`select ${column} from loans`)).message, column).toBe(
        `"${column}" is a system column, which a query may not read.`,
      );
    }
  });

  test("each function that names its own columns gives them", async () => {
    for (const name of ["jsonb_each", "jsonb_each_text", "json_each", "json_each_text"]) {
      await check(`select e.key, e.value from ${name}('{}') e`);
    }
    for (const name of [
      "jsonb_array_elements",
      "jsonb_array_elements_text",
      "json_array_elements",
      "json_array_elements_text",
    ]) {
      await check(`select e.value from ${name}('[]') e`);
      expect((await refused(`select e.key from ${name}('[]') e`)).message).toContain(
        "is a function in FROM",
      );
    }
  });
});

describe("a table read where its rows are", () => {
  test("its names are quoted, a quote in them included", async () => {
    const table = {
      schema: 'ws "1',
      table: 't"loans',
      columns: [
        { name: "id", physical: "id" },
        { name: 'say "hi"', physical: 'c"2' },
      ],
    };
    const checked = await checkQuery("select l.id from loans l", {
      ...scope,
      direct: new Map([["loans", table]]),
    });
    expect(checked.sql).toContain('"c""2" AS "say ""hi"""');
    expect(checked.sql).toContain('"ws ""1"."t""loans"');
  });
});
