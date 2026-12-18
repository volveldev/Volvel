import { sql } from "@volvel/db";
import { ALLOWED_FUNCTIONS, checkQuery, QueryRefused } from "@volvel/sql";
import { afterAll, beforeAll, expect, test } from "vitest";
import { learnWholeRowFunctions } from "./kernel/data/stores.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * A name after a table or after a function in FROM is a column, or else refused: no function
 * of Postgres or of an extension is reached that way unless it is on the list. Postgres says which
 * names it takes there (`EXPLAIN`, which runs nothing), and the checker must refuse each one the
 * list leaves out. CI runs this file on each Postgres it tests.
 */
let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.stop();
});

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The names not on the list that Postgres takes in the query `make` writes. */
async function namesTaken(make: (name: string) => string): Promise<string[]> {
  const functions = await sql<{ name: string }>`
    select distinct proname as name from pg_proc
    where pronargs >= 1 and pronargs - pronargdefaults <= 1 order by 1
  `.execute(t.db);
  const taken: string[] = [];
  for (const { name } of functions.rows) {
    if (ALLOWED_FUNCTIONS.has(name)) continue;
    try {
      await sql.raw(`explain ${make(quoted(name))}`).execute(t.db);
      taken.push(name);
    } catch {
      // Not a name Postgres takes there.
    }
  }
  return taken;
}

async function allowed(query: string): Promise<boolean> {
  try {
    await checkQuery(query, { schema: "q", tables: new Set(["loans"]) });
    return true;
  } catch (error) {
    if (error instanceof QueryRefused) return false;
    throw error;
  }
}

/** How many names Postgres takes in `explain`'s query, and those the checker allows in `checked`'s. */
async function passed(
  explain: (name: string) => string,
  checked: (name: string) => string,
): Promise<{ taken: number; passed: string[] }> {
  const taken = await namesTaken(explain);
  const through: string[] = [];
  for (const name of taken) {
    if (await allowed(checked(quoted(name)))) through.push(name);
  }
  return { taken: taken.length, passed: through };
}

const afterRow = (name: string) => `select s.${name} from (select 1 as vx_only) s`;
const afterTable = (name: string) => `select s.${name} from loans s`;

test("a name after a table is no function the list leaves out", async () => {
  const found = await passed(afterRow, afterTable);
  expect(found.taken).toBeGreaterThan(0);
  expect(found.passed).toEqual([]);
});

test("a function a database adds that takes a whole row is refused after a table", async () => {
  // One of a pseudo-type, one of a domain over a row's type, and one that takes a VARIADIC list.
  await sql`
    create or replace function public.vx_row_probe(anyelement) returns text
    language sql immutable as 'select ''x'''
  `.execute(t.db);
  await sql`create type public.vx_pair as (vx_only int)`.execute(t.db);
  await sql`create domain public.vx_pair_domain as public.vx_pair`.execute(t.db);
  await sql`
    create or replace function public.vx_domain_probe(public.vx_pair_domain) returns text
    language sql immutable as 'select ''x'''
  `.execute(t.db);
  await sql`
    create or replace function public.vx_variadic_probe(variadic anyarray) returns text
    language sql immutable as 'select ''x'''
  `.execute(t.db);
  await learnWholeRowFunctions(t.db);
  const taken = await namesTaken(afterRow);
  for (const name of ["vx_row_probe", "vx_domain_probe", "vx_variadic_probe"]) {
    expect(taken, name).toContain(name);
    expect(await allowed(`select s.${name} from loans s`), name).toBe(false);
  }
  const found = await passed(afterRow, afterTable);
  expect(found.passed).toEqual([]);
});

test("a name after a function in FROM is no function the list leaves out", async () => {
  for (const [alias, from] of [
    ["s", "unnest(array['x']) s"],
    ["s", "generate_series(1, 1) s"],
    ["s", "jsonb_array_elements_text('[]'::jsonb) s"],
    ["s", "rows from (unnest(array['x'])) s"],
    ["unnest", "unnest(array['x'])"],
    ["text", "cast('a' as text)"],
    ["s", "cast('a' as text) s"],
    ["coalesce", "coalesce('a')"],
    ["nullif", "nullif('a', 'b')"],
    ["greatest", "greatest('a', 'b')"],
    ["text", "rows from (cast('a' as text))"],
    ["vx_only", "(select 1 as vx_only) l, lateral cast(l.vx_only as text)"],
  ] as const) {
    const query = (name: string) => `select ${alias}.${name} from ${from}`;
    const found = await passed(query, query);
    expect(found.taken, from).toBeGreaterThan(0);
    expect(found.passed, from).toEqual([]);
  }
});
