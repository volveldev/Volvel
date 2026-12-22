import { describe, expect, test } from "vitest";
import { addWholeRowFunctions } from "./allowed.js";
import { checkQuery, QueryRefused } from "./parse.js";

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
const flat = (sql: string) => sql.replace(/\s+/g, " ").trim();

describe("what a query may be", () => {
  test("a join, a WITH, a filter, a window and a union are read through the workspace's views", async () => {
    const checked = await check(`
      with late as (
        select l.id, d.name, l.status
        from loans l join devices d on d.id = l.device
        where l.due < now() and l.status = any($1)
      )
      select name, count(*) filter (where status = 'overdue') as n,
        rank() over (partition by name order by count(*) desc)
      from late group by name having count(*) > $2
      union all select null, 0, 0 order by 2 desc limit 10`);
    expect(checked.tables).toEqual(["devices", "loans"]);
    expect(checked.parameters).toBe(2);
    const sql = flat(checked.sql);
    expect(sql).toContain("FROM q_w1.loans AS l JOIN q_w1.devices AS d");
    // The name the query defined is its own, and is left alone.
    expect(sql).toContain("FROM late");
    expect(sql).not.toContain("q_w1.late");
  });

  test("a table whose path has a slash is named in quotes, and keeps its name in the query", async () => {
    const checked = await check(
      `select "lending/requests".id from "lending/requests" where "lending/requests".open`,
    );
    expect(checked.tables).toEqual(["lending/requests"]);
    expect(flat(checked.sql)).toBe(
      `SELECT "lending/requests".id FROM q_w1."lending/requests" WHERE "lending/requests".open`,
    );
  });

  test("casts, CASE, EXTRACT, AT TIME ZONE, subqueries and arrays are allowed", async () => {
    await check(`
      select id::text, cast(fee as numeric(10,2)), extract(year from due),
        due at time zone 'UTC', case when fee > 0 then 'paid' else 'free' end,
        coalesce(note, ''), (select max(fee) from loans), array[1,2,3],
        current_date, substring(note from 1 for 3), trim(both ' ' from note),
        date_trunc('month', due), jsonb_build_object('a', fee) ->> 'a'
      from loans where id in (select id from loans) and exists (select 1 from devices)
        and note ilike '%x%' and fee between 1 and 2 and due is not null`);
  });

  test("a function that gives rows can be read from, when it is one of the allowed", async () => {
    const checked = await check(
      "select n, u from generate_series(1, 3) as n, unnest(array['a', 'b']) as u",
    );
    expect(flat(checked.sql)).toContain("generate_series(1, 3)");
    expect((await refused("select * from pg_ls_dir('.') as f")).message).toMatch(/not one a query/);
  });

  test("JSON landed as it comes is flattened with its operators and the functions that give rows (#518)", async () => {
    const raw = { schema: "q_w1", tables: new Set(["raw/orders"]) };
    // The issue's own example: a document's fields, cast, and one row for each of its items.
    const flattened = await checkQuery(
      `select p.payload->>'id' as id, (p.payload->>'amount')::numeric as amount,
         i.value->>'sku' as sku
       from "raw/orders" p cross join lateral jsonb_array_elements(p.payload->'items') as i`,
      raw,
    );
    expect(flattened.tables).toEqual(["raw/orders"]);
    expect(flattened.columns?.map((one) => one.name)).toEqual(["id", "amount", "sku"]);
    expect(flat(flattened.sql)).toContain(
      `FROM q_w1."raw/orders" AS p CROSS JOIN LATERAL jsonb_array_elements(p.payload -> 'items') AS i`,
    );
    // Every way of reaching into a document, and of typing what is found.
    for (const sql of [
      `select payload -> 'delivery' ->> 'clinic', payload #> '{delivery,eta}', payload #>> '{delivery,eta}'
       from "raw/orders"`,
      `select payload ? 'delivery', payload ?| array['a', 'b'], payload ?& array['a'],
         payload @> '{"status": "delivered"}', '{}'::jsonb <@ payload, payload - 'lines',
         payload || '{"x": 1}', (payload ->> 'placed_at')::timestamptz, (payload #>> '{delivery,eta}')::date
       from "raw/orders" where payload @? '$.lines[*] ? (@.quantity > 50)' and payload @@ '$.total_cents > 0'`,
      // A column definition list types each column as it comes out.
      `select o.payload ->> 'id' as id, l.sku, l.quantity, l.unit_price_cents::numeric / 100 as price
       from "raw/orders" o, jsonb_to_recordset(o.payload -> 'lines') as l(sku text, quantity int, unit_price_cents bigint)`,
      `select d.* from "raw/orders" o
       cross join lateral jsonb_to_record(o.payload -> 'delivery') as d(clinic text, eta date, carrier varchar(40) collate "C")`,
      `select r.* from json_to_recordset('[{"a": 1}]'::json) as r(a int)`,
      `select r.a from json_to_record('{"a": "x"}') as r(a text)`,
      // With its place in the array, and beside another function, as ROWS FROM gives them.
      `select o.id, i.line, i.n from "raw/orders" o,
         lateral jsonb_array_elements(o.payload -> 'lines') with ordinality as i(line, n)`,
      `select * from rows from (jsonb_to_recordset('[{"a": 1}]') as (a int), generate_series(1, 2))
         with ordinality as x(a, s, n)`,
      `select e.key, e.value from "raw/orders" o, jsonb_each(o.payload) e`,
      `select t from "raw/orders" o, jsonb_array_elements_text(o.payload -> 'tags') as t`,
      `select k from "raw/orders" o, jsonb_object_keys(o.payload) as k`,
      `select q from "raw/orders" o, jsonb_path_query(o.payload, '$.lines[*].sku') as q`,
      `select jsonb_path_match(payload, '$.total_cents > 100') from "raw/orders"`,
      `select json_strip_nulls('{"a": null}'::json), jsonb_set_lax(payload, '{x}', null) from "raw/orders"`,
    ]) {
      expect((await checkQuery(sql, raw)).sql, sql).toMatch(/^SELECT/);
    }
  });

  test("a function's column list is written again as it was read", async () => {
    const checked = await check(
      "select * from jsonb_to_recordset('[]') as t(a int, b text, c numeric(10, 2), d jsonb, e text[])",
    );
    expect(flat(checked.sql)).toBe(
      "SELECT * FROM jsonb_to_recordset('[]') t (a int, b text, c numeric(10, 2), d jsonb, e text[])",
    );
  });

  test("what the text says is not what runs: it is written again from what was read", async () => {
    const checked = await check("select /* set_config('app.principal','x',true) */ 1 -- drop");
    expect(flat(checked.sql)).toBe("SELECT 1");
  });

  test("for a model, each table is read where its rows are, under the name the query gave it (decision 0012)", async () => {
    const loans = {
      schema: "ws_w1",
      table: "t_loans",
      columns: [
        { name: "id", physical: "id" },
        { name: "due", physical: "due__2" },
      ],
    };
    const checked = await checkQuery(
      `with late as (select id from loans where due < now())
       select l.id, r.id as request from loans l
       join "lending/requests" r on true
       where l.id in (select id from late) and exists (select 1 from loans)`,
      { ...scope, direct: new Map([["loans", loans]]) },
    );
    const sql = flat(checked.sql);
    expect(checked.tables).toEqual(["lending/requests", "loans"]);
    // Each of the three places loans is named becomes a subselect over its table.
    expect(sql.match(/FROM \( SELECT id, due__2 AS due FROM ws_w1\.t_loans \)/g)).toHaveLength(3);
    expect(sql).toContain("ws_w1.t_loans ) AS l");
    expect(sql).toContain("ws_w1.t_loans ) AS loans");
    // A table it is not given is read through its view, and a name the WITH defines is left alone.
    expect(sql).toContain('q_w1."lending/requests" AS r');
    expect(sql).toContain("FROM late");
  });

  test("a name the platform's own WITH defines is read as named, not as a table (#669)", async () => {
    const checked = await checkQuery("select l.id from this join loans l on l.id = this.id", {
      ...scope,
      defined: new Set(["this"]),
    });
    const sql = flat(checked.sql);
    expect(checked.tables).toEqual(["loans"]);
    expect(checked.reads.map((one) => one.name)).toEqual(["loans"]);
    expect(sql).toContain("FROM this JOIN q_w1.loans");
    // Without it, `this` is a table the workspace does not have.
    await expect(checkQuery("select * from this", scope)).rejects.toThrow(/no table "this"/);
  });
});

describe("what a query may not be", () => {
  test("anything but one SELECT", async () => {
    expect((await refused("select 1; select 2")).message).toMatch(/One query at a time/);
    expect((await refused("")).message).toMatch(/no query/);
    for (const sql of [
      "delete from loans",
      "update loans set fee = 0",
      "insert into loans (id) values (1)",
      "drop table loans",
      "truncate loans",
      "set role postgres",
      "copy loans to stdout",
      "create table x as select 1",
      "do $$ begin end $$",
      "call something()",
      "explain select 1",
      "show server_version",
      "listen x",
      "vacuum",
    ]) {
      expect((await refused(sql)).message, sql).toMatch(/Only SELECT/);
    }
  });

  test("a change hidden inside a SELECT", async () => {
    expect(
      (await refused("with x as (delete from loans returning *) select * from x")).message,
    ).toMatch(/Only SELECT/);
    expect(
      (await refused("with x as (update loans set fee = 0 returning *) select * from x")).message,
    ).toMatch(/Only SELECT/);
    expect((await refused("select * into copy from loans")).message).toMatch(/INTO/);
    expect((await refused("select * from loans for update")).message).toMatch(/lock/);
    expect((await refused("select * from loans for share skip locked")).message).toMatch(/lock/);
  });

  test("saying who is asking, or reading it", async () => {
    for (const sql of [
      "select set_config('app.principal', 'someone-else', true)",
      "select set_config('app.claim', '{}', true) from loans",
      "select current_setting('app.claim')",
      "select pg_catalog.set_config('app.data_all', 'on', true)",
      "select * from loans where id = (select set_config('app.data_all','on',true))::int",
      "select count(*) filter (where set_config('a','b',true) is not null) from loans",
      "select 1 order by set_config('a','b',true)",
      "select * from loans l join devices d on set_config('a','b',true) = d.name",
      "select rank() over (order by set_config('a','b',true))",
    ]) {
      expect((await refused(sql)).message, sql).toMatch(/set_config\(\)|current_setting\(\)/);
    }
    for (const sql of [
      "select current_user",
      "select session_user",
      "select current_role",
      "select current_schema",
      "select current_catalog",
      "select user",
    ]) {
      expect((await refused(sql)).message, sql).toMatch(/date and time keywords|not one a query/);
    }
  });

  test("a function that waits, reads the server, or runs SQL of its own", async () => {
    for (const name of [
      "pg_sleep(10)",
      "pg_read_file('/etc/passwd')",
      "pg_ls_dir('.')",
      "query_to_xml('select 1', true, true, '')",
      "dblink('x', 'select 1')",
      "lo_import('/etc/passwd')",
      "pg_terminate_backend(1)",
      "pg_advisory_lock(1)",
      "nextval('s')",
      "txid_current()",
      "version()",
      "pg_backend_pid()",
      "inet_server_addr()",
      "has_table_privilege('loans', 'select')",
      "pg_get_viewdef('loans')",
      "obj_description(1)",
      "current_database()",
    ]) {
      expect((await refused(`select ${name}`)).message, name).toMatch(/not one a query may call/);
    }
    expect((await refused("select public.count(1)")).message).toMatch(/schema/);
    expect((await refused("select * from pg_sleep(1)")).message).toMatch(/not one a query/);
  });

  test("a table that is not this workspace's, however it is named", async () => {
    for (const sql of [
      "select * from pg_class",
      "select * from pg_catalog.pg_class",
      "select * from information_schema.tables",
      "select * from pg_roles",
      "select * from public.loans",
      "select * from ws_w1.t_loans",
      "select * from q_w2.loans",
      "select * from db.q_w1.loans",
      "select * from loans, pg_stat_activity",
      "select * from loans where id in (select oid from pg_class)",
      "select (select count(*) from pg_settings) from loans",
      "select * from nothing",
    ]) {
      const error = await refused(sql);
      expect(error.message, sql).toMatch(/no table|schema may not be named/);
    }
  });

  test("a name a WITH defines is the query's own only where SQL says it is", async () => {
    // Inside itself a WITH query's name is the table of that name, unless the WITH is RECURSIVE.
    expect(
      (await refused("with pg_class as (select * from pg_class) select * from pg_class")).message,
    ).toMatch(/no table "pg_class"/);
    // One defined in a subquery is not defined beside it.
    expect(
      (
        await refused(
          "select * from pg_roles, (with pg_roles as (select 1 as x) select * from pg_roles) s",
        )
      ).message,
    ).toMatch(/no table "pg_roles"/);
    // A later one is not seen by an earlier one.
    expect(
      (await refused("with a as (select * from b), b as (select 1) select * from a")).message,
    ).toMatch(/no table "b"/);
    // And where it is seen, it is the query's, though a table has the same name.
    const shadow = await check("with loans as (select 1 as id) select * from loans");
    expect(shadow.tables).toEqual([]);
    const recursive = await check(
      "with recursive n as (select 1 as i union all select i + 1 from n where i < 5) select * from n",
    );
    expect(recursive.tables).toEqual([]);
    // Each branch of a union and each subquery is read with the same care.
    expect((await refused("select 1 union select count(*) from pg_class")).message).toMatch(
      /no table/,
    );
  });

  test("a cast that reads the catalog, a system column, sampling, and XML", async () => {
    expect((await refused("select 'pg_authid'::regclass")).message).toMatch(/cast to regclass/);
    expect((await refused("select 'now'::regproc")).message).toMatch(/cast to regproc/);
    expect((await refused("select cast(1 as oid)")).message).toMatch(/cast to oid/);
    expect((await refused("select 1::public.text")).message).toMatch(/schema/);
    expect((await refused("select ctid from loans")).message).toMatch(/system column/);
    expect((await refused("select l.xmin from loans l")).message).toMatch(/system column/);
    expect((await refused("select tableoid::regclass from loans")).message).toMatch(
      /system column|regclass/,
    );
    expect((await refused("select * from loans tablesample system (10)")).message).toMatch(
      /TABLESAMPLE/,
    );
    expect((await refused("select xmlelement(name a, 'b')")).message).toMatch(/not supported/);
    expect((await refused("select 1 operator(public.+) 2")).message).toMatch(/operator/);
  });

  test("an operator is Postgres's own wherever a query names one", async () => {
    for (const sql of [
      "select 1 operator(public.+) 2",
      "select id from loans where id operator(public.=) any (array[1])",
      "select id from loans where id operator(public.=) all (array[1])",
      "select id from loans where (id, fee) operator(public.<) (1, 2)",
      "select id from loans where id operator(public.=) any (select id from devices)",
      "select id from loans where id operator(public.<>) all (select id from devices)",
      "select id from loans where (id, fee) operator(public.<) (select id, fee from devices)",
      "select id from loans where id operator(public.<) (select max(id) from devices)",
      "select id from loans order by id using operator(public.<)",
      "select id from loans order by fee, id using operator(myschema.>)",
      "select array_agg(id order by id using operator(public.<)) from loans",
      "select rank() over (order by id using operator(public.<)) from loans",
      "select (select id from devices order by id using operator(public.<) limit 1) from loans",
    ]) {
      expect((await refused(sql)).message, sql).toMatch(
        /An operator may not be named with a schema/,
      );
    }
    // Postgres's own, named or not, is allowed in each of these places.
    await check(`
      select id, array_agg(fee order by fee using >) over (order by id using operator(pg_catalog.<))
      from loans
      where id operator(pg_catalog.=) any (array[1]) and fee = any (select fee from devices)
        and (id, fee) < (1, 2) and id operator(pg_catalog.<>) all (select id from devices)
      order by id using <, fee using operator(pg_catalog.>)`);
  });

  test("a JSON function or a column list is no way past the list (#518)", async () => {
    // A column list's type is checked as a cast's: none that reads the catalog, none of a schema's.
    for (const [sql, reason] of [
      [`select * from jsonb_to_record('{"a": "pg_authid"}') as t(a regclass)`, /cast to regclass/],
      [`select * from jsonb_to_recordset('[]') as t(a int, b regproc)`, /cast to regproc/],
      [`select * from jsonb_to_record('{"a": 1}') as t(a oid)`, /cast to oid/],
      [
        `select * from jsonb_to_record('{}') as t(a pg_catalog.regnamespace)`,
        /cast to regnamespace/,
      ],
      [`select * from jsonb_to_record('{}') as t(a public.secret)`, /schema/],
      [`select * from jsonb_to_record('{}') as t(a pg_class)`, /cast to pg_class/],
      [`select * from jsonb_to_record('{}') as t(a record)`, /cast to record/],
      [`select * from json_to_recordset('[]') as t(a xml)`, /cast to xml/],
      [`select * from rows from (jsonb_to_record('{}') as (a regclass)) as x`, /cast to regclass/],
      [
        `select * from jsonb_to_record('{}') as t(a int collate "C", b int[], c pg_catalog.regrole)`,
        /cast to regrole/,
      ],
      // A function that fills a row of a table's type, or a type the tenant names.
      [
        `select * from jsonb_populate_record(null::loans, '{}')`,
        /jsonb_populate_record\(\) is not one/,
      ],
      [`select * from jsonb_populate_recordset(null::pg_class, '[]')`, /not one a query may call/],
      [`select * from json_populate_record(null::record, '{}')`, /not one a query may call/],
      // A function on the list is no way to one that is not, in FROM or in its arguments.
      [
        `select * from jsonb_to_record(query_to_xml('select 1', true, true, '')::text::jsonb) as t(a int)`,
        /query_to_xml\(\) is not one/,
      ],
      [`select * from jsonb_array_elements(to_jsonb(pg_ls_dir('.')))`, /pg_ls_dir\(\) is not one/],
      [
        `select * from jsonb_to_recordset((select jsonb_agg(c) from pg_class c)) as t(relname text)`,
        /no table "pg_class"/,
      ],
      [
        `select * from jsonb_each(row_to_json((select s from pg_settings s limit 1))::jsonb)`,
        /no table "pg_settings"/,
      ],
      [
        `select * from loans, lateral jsonb_array_elements(to_jsonb(loans.ctid::text)) e`,
        /system column/,
      ],
      [
        `select * from pg_catalog.jsonb_to_record('{}') as t(a int), public.jsonb_each('{}')`,
        /schema/,
      ],
      [
        `select * from jsonb_path_query('{}', '$.a', current_setting('x')::jsonb)`,
        /current_setting\(\) is not one/,
      ],
      [`select * from jsonb_path_query_tz('{}', '$.a.datetime()')`, /not one a query may call/],
      [`select * from xmltable('/a' passing '<a/>' columns x int)`, /not supported/],
    ] as const) {
      expect((await refused(sql)).message, sql).toMatch(reason);
    }
  });

  test("a name after a value in brackets is refused", async () => {
    for (const name of ["pg_typeof", "quote_ident", "sha256", "lower"]) {
      for (const sql of [
        `select ('x'::text).${name}`,
        `select (note).${name} from loans`,
        `select (l.note).${name} from loans l`,
        `select id from loans where (note).${name} is not null`,
        `select id from loans order by (note).${name}`,
        `select id from loans where id in (select id from devices d where (d.name).${name} = '')`,
        `select (select (note).${name} from loans limit 1)`,
        `select count(*) from loans group by (note).${name} having count((note).${name}) > 0`,
        `select * from loans l join devices d on (d.name).${name} = l.note`,
        `with x as (select (note).${name} as v from loans) select v from x`,
        `select * from loans, lateral jsonb_each(to_jsonb((note).${name})) e`,
        `select rank() over (order by (note).${name}) from loans`,
        `select (note::text).${name}, (array[note])[1] from loans`,
        `select ((note)).${name} from loans`,
      ]) {
        const error = await refused(sql);
        expect(error.message, sql).toMatch(/A name after a value in brackets/);
        expect(error.line, sql).toBe(1);
      }
    }
    // A field of a row is refused the same way: the column is named after its table instead.
    expect((await refused("select (l).id from loans l")).message).toMatch(/after a value/);
    expect((await refused("select (jsonb_each('{}')).key")).message).toMatch(/after a value/);
    // What comes after a value without a name is allowed.
    await check(
      "select (array[1, 2])[1], (l).*, (payload)[1:2] from loans l, devices d where (d.tags)[1] = 'a'",
    );
  });

  test("a column is named alone or after its table, and never names a function the list leaves out", async () => {
    for (const name of [
      "pg_typeof",
      "pg_column_size",
      "pg_column_compression",
      "pg_column_toast_chunk_id",
      "pg_collation_for",
      "record_out",
      "quote_nullable",
    ]) {
      for (const sql of [
        `select l.${name} from loans l`,
        `select id from loans where loans.${name} is not null`,
        `select id from loans l order by l.${name}`,
        `select (select l.${name}) from loans l`,
        `select * from loans l where exists (select 1 from devices d where d.${name} > 0)`,
      ]) {
        expect((await refused(sql)).message, sql).toContain(`names the function ${name}()`);
      }
    }
    for (const sql of [
      "select q_w1.loans.id from loans",
      "select q_w1.loans.pg_typeof from loans",
      "select db.q_w1.loans.id from loans",
      "select l.note.current_setting from loans l",
      "select q_w1.loans.* from loans",
    ]) {
      expect((await refused(sql)).message, sql).toMatch(
        /A column is named alone or after its table/,
      );
    }
    // A column and a table's column are allowed, with any name, as is a whole row and a function
    // on the list run on one.
    await check(
      `select id, l.id, l.note, l."Due date", "lending/requests".id, l.*, l.to_jsonb, l.count
       from loans l, "lending/requests"`,
    );
  });

  test("a function in FROM is followed only by the columns its rows have by name", async () => {
    for (const name of ["pg_typeof", "quote_ident", "sha256", "lower", "x"]) {
      for (const sql of [
        `select s.${name} from unnest(array['x']) s`,
        `select g.${name} from generate_series(1, 1) g`,
        `select e.${name} from jsonb_array_elements_text('[]'::jsonb) e`,
        `select e.${name} from jsonb_each('{}') e`,
        `select s.${name} from rows from (unnest(array['x'])) s`,
        `select s.${name} from rows from (unnest(array['x']), generate_series(1, 2)) s`,
        `select unnest.${name} from unnest(array['x'])`,
        `select s.${name} from unnest(array['x']) with ordinality s`,
        `select t.${name} from jsonb_to_record('{}') as t(a text)`,
        `select s.${name} from unnest(array['x']) as s(v)`,
        `select id from loans l, lateral unnest(array[l.note]) s where s.${name} is not null`,
        `select id from loans, unnest(array[note]) s order by s.${name}`,
        `select (select s.${name} from unnest(array['x']) s)`,
        `select * from loans where exists (select 1 from generate_series(1, 2) g where g.${name} = 1)`,
      ]) {
        expect((await refused(sql)).message, sql).toContain("is a function in FROM");
      }
    }
    // What is read from in FROM as a function is a call of one, and no other expression.
    for (const sql of [
      "select text.pg_typeof from cast('a' as text)",
      "select c.pg_typeof from cast('a' as text) as c",
      "select coalesce.pg_typeof from coalesce('a')",
      "select nullif.pg_typeof from nullif('a', 'b')",
      "select greatest.pg_typeof from greatest('a', 'b')",
      "select least.pg_typeof from least('a', 'b')",
      "select d.pg_typeof from current_date d",
      "select text.pg_typeof from rows from (cast('a' as text))",
      "select s.pg_typeof from rows from (unnest(array['x']), cast('a' as text)) s",
      "select id.pg_typeof from loans l, lateral cast(l.id as text)",
      "select (select text.pg_typeof from cast('a' as text))",
      "select id from loans l where exists (select 1 from coalesce(l.note) c where c.pg_typeof > '')",
      "select * from loans, (select * from cast('a' as text)) s",
    ]) {
      expect((await refused(sql)).message, sql).toContain("Only a function's rows may be read");
    }
    // A name given to more than one function keeps only the columns all of them have.
    expect(
      (
        await refused(
          "select s.v from jsonb_to_record('{}') as s(v text), (select 1 from unnest(array['x']) s) y",
        )
      ).message,
    ).toContain("is a function in FROM");
    // The columns a query names, those the function names itself, and the whole row are allowed.
    for (const sql of [
      "select s from unnest(array['x']) s",
      "select s.v from unnest(array['x']) as s(v)",
      "select s.v, s.n from unnest(array['x']) with ordinality as s(v, n)",
      "select s.ordinality from unnest(array['x']) with ordinality s",
      "select e.key, e.value, e.* from jsonb_each('{}') e",
      "select i.value from jsonb_array_elements('[]') i",
      "select t.a from jsonb_to_record('{}') as t(a text)",
      "select x.a, x.s, x.n from rows from (jsonb_to_recordset('[]') as (a int), generate_series(1, 2)) with ordinality as x(a, s, n)",
      "select y.a from rows from (jsonb_to_recordset('[]') as (a int), jsonb_to_record('{}') as (b int)) y",
      "select l.id, l.note from loans l, unnest(array[l.note]) s",
    ]) {
      expect((await check(sql)).sql, sql).toMatch(/^SELECT/);
    }
  });

  test("a function a database adds that takes a whole row is refused after a table", async () => {
    await check("select l.vx_row_probe from loans l");
    addWholeRowFunctions(["vx_row_probe"]);
    expect((await refused("select l.vx_row_probe from loans l")).message).toContain(
      "names the function vx_row_probe()",
    );
  });

  test("a refusal says where", async () => {
    const error = await refused("select id\nfrom loans\nwhere pg_sleep(1) is null");
    expect(error).toMatchObject({ line: 3, column: 7 });
    const syntax = await refused("select from where");
    expect(syntax.message).toMatch(/syntax error/);
    expect(syntax.line).toBe(1);
    const table = await refused("select *\n  from pg_class");
    expect(table).toMatchObject({ line: 2, column: 8 });
  });

  // The place is the first character of what the parser could not take. A column counts as an
  // editor counts it: 😀 is one character to Postgres, two in a JavaScript string and four bytes.
  test.each([
    ["at the start of a line", "select 1 +\nfrom loans", 2, 1],
    ["at the first word", "selec 1", 1, 1],
    ["after spaces and empty lines", "\n\n  selec 1", 3, 3],
    ["in the middle of a line", "select 1 from a where x = = 2", 1, 27],
    ["after lines that end as Windows ends them", "select 1 +\r\nfrom loans", 2, 1],
    ["after letters of two bytes", "select 'éé' + from loans", 1, 15],
    ["after characters of four bytes", "select '😀😀' + from loans", 1, 17],
    ["on a line after such characters", "select '😀é' -- 😀\n  , , 2", 2, 5],
    ["at a quote that does not end", "select 1,\n  'abc", 2, 3],
    ["at a quote that does not end, first", "'abc", 1, 1],
    ["at the end, where more was to come", "select 1 +", 1, 11],
  ])("a syntax error says where: %s", async (_, query, line, column) => {
    expect(await refused(query)).toMatchObject({ line, column });
  });

  test("an error the parser gives no place for has none", async () => {
    const deep = await refused(`select 1${"+1".repeat(50_000)}`);
    expect(deep.message).toBe("stack depth limit exceeded");
    expect(deep.line).toBeUndefined();
    expect(deep.column).toBeUndefined();
  });
});
