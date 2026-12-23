import { Database, openExternalPostgres, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import {
  createTestMysql,
  sourceEngineMissing,
  type TestSourceDatabase,
} from "@volvel/db/testing-sources";
import { readJsonValue, roundedOf } from "@volvel/widgets/internal/json";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readTools } from "./kernel/assistant/read-tools.js";
import { workspaceSchema } from "./kernel/data/apply.js";
import { type Boards, manifest, startBoards } from "./testing-board.js";

/**
 * A number in a `json` column with more digits than a double holds (#1160). An answer gives it
 * rounded, as it always did, and says so beside it; what would store another number is refused.
 */

const ID = "1234567890123456789";
const NUMBERS = [{ path: "/id", number: ID }];
const missing = await sourceEngineMissing("mysql");

let on: Boards;
let workspace: string;
let sourceDb: TestDatabase;
let source: Database;
let mysql: TestSourceDatabase | undefined;
/** The row whose JSON was written with SQL, as a sync or a model writes it. */
let id: string;

/** A request with its body as text: `JSON.stringify` cannot write the number. */
async function raw(method: "POST" | "PATCH", url: string, payload: string) {
  const answer = await on.t.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...on.alice.headers, "content-type": "application/json" },
    payload,
  });
  return { status: answer.statusCode, body: JSON.parse(answer.body), headers: answer.headers };
}
/** What the table holds in `extra` for a title, as the database writes it. */
async function stored(title: string): Promise<string | undefined> {
  const found = await sql<{ x: string }>`
    select extra::text as x from ${sql.id(workspaceSchema(workspace), "t_notes")} where title = ${title}
  `.execute(on.t.db);
  return found.rows[0]?.x;
}

beforeAll(async () => {
  const form = {
    title: "Notes",
    pages: [
      {
        id: "edit",
        title: "Edit",
        kind: "modal",
        record: { table: "notes" },
        widgets: [
          {
            id: "f",
            type: "core/form",
            at: { x: 0, y: 0, w: 6, h: 8 },
            data: { record: { source: { record: "this" } } },
            config: {
              mode: "edit",
              fields: [{ column: "title" }, { column: "extra" }],
              submit: {
                steps: [
                  {
                    do: "update",
                    record: "this",
                    set: { title: { asked: "title" }, extra: { asked: "extra" } },
                  },
                ],
              },
            },
          },
          {
            id: "copy",
            type: "core/button",
            at: { x: 0, y: 8, w: 6, h: 2 },
            config: { label: "Copy" },
            on: {
              click: {
                steps: [
                  { do: "update", record: "this", set: { copied: { record: "extra" } } },
                  {
                    do: "create",
                    table: "notes",
                    set: { title: { value: "made" }, extra: { record: "extra" } },
                  },
                ],
              },
            },
          },
        ],
      },
    ],
  };
  on = await startBoards([
    manifest("table", "notes", {
      columns: {
        title: { type: "text" },
        extra: { type: "json" },
        copied: { type: "json" },
        amount: { type: "number" },
      },
    }),
    manifest("data_source", "old", { connector: "postgres" }),
    manifest("data_source", "shop", { connector: "mysql" }),
    { ...manifest("interface", "s", form), schemaVersion: 2 },
  ]);
  workspace = on.ws.split("/").at(-1) as string;
  await sql`
    insert into ${sql.id(workspaceSchema(workspace), "t_notes")} (id, title, extra) values
      (gen_random_uuid(), 'sql', ${`{"a": 1, "id": ${ID}}`}::jsonb),
      (gen_random_uuid(), 'bare', ${ID}::jsonb),
      (gen_random_uuid(), 'exact', '{"a": 1.0, "b": 1e2, "c": 0.1, "d": "1234567890123456789"}'),
      (gen_random_uuid(), 'text', '"12"')
  `.execute(on.t.db);
  id = (await on.alice.get(`${on.ws}/rows/notes?sort=created_at`)).body.items.find(
    (row: { title: string }) => row.title === "sql",
  ).id;

  sourceDb = await createTestDatabase();
  source = new Database({ connectionString: sourceDb.connectionString });
  await sql
    .raw(
      `create table weight (n int primary key, kilos real, doc jsonb);
       insert into weight values (1, 0.1, '{"id": 1234567890123456789}'), (2, 16777216, '{"id": 5}');
       create table visit (visit_no int primary key, doc jsonb, plain json);
       insert into visit values (1, '{"id": ${ID}}', '{"id":  ${ID}}')`,
    )
    .execute(source.router.platform());
  const url = new URL(sourceDb.connectionString);
  const bound = await on.alice.put(`${on.ws}/data-source-bindings/old`, {
    config: {
      host: url.hostname,
      port: Number(url.port),
      database: url.pathname.slice(1),
      user: decodeURIComponent(url.username),
    },
    password: decodeURIComponent(url.password),
    writable: true,
  });
  expect(bound.status, JSON.stringify(bound.body)).toBe(204);
  if (missing) return;
  mysql = await createTestMysql();
  await mysql.query(
    `create table things (n int primary key, doc json);
     insert into things values (1, '{"id": ${ID}, "é": "ñ"}'), (2, '"12"')`,
  );
  const shop = await on.alice.put(`${on.ws}/data-source-bindings/shop`, {
    config: {
      host: mysql.host,
      port: mysql.port,
      database: mysql.database,
      user: mysql.readUser,
      tls: "encrypt",
    },
    password: mysql.readPassword,
  });
  expect(shop.status, JSON.stringify(shop.body)).toBe(204);
}, 90_000);

afterAll(async () => {
  await on?.t.stop();
  await source?.close();
  await sourceDb?.drop();
  await mysql?.drop();
});

describe("an answer says which numbers it rounded", () => {
  test("a page of rows, whose rows are as they were", async () => {
    const { body } = await on.alice.get(`${on.ws}/rows/notes?sort=created_at`);
    const of = (title: string) =>
      body.items.findIndex((row: { title: string }) => row.title === title);
    expect(body.items[of("sql")].extra).toEqual({ a: 1, id: Number(ID) });
    expect(body.items[of("exact")].extra).toEqual({ a: 1, b: 100, c: 0.1, d: ID });
    expect(body.items[of("text")].extra).toBe("12");
    expect(body.items[of("bare")].extra).toBe(Number(ID));
    expect(body.roundedNumbers).toHaveLength(2);
    expect(body.roundedNumbers).toEqual(
      expect.arrayContaining([
        { row: of("sql"), column: "extra", numbers: NUMBERS },
        { row: of("bare"), column: "extra", numbers: [{ path: "", number: ID }] },
      ]),
    );
  });

  test("numbers deep in lists and objects, each by where it is", async () => {
    const other = "0.12345678901234567891";
    const doc = `{"a":[1,{"b/c":[[${ID}],2]}],"d":{"e":{"f":-${ID}}},"g":["${ID}",${other}]}`;
    await sql`
      insert into ${sql.id(workspaceSchema(workspace), "t_notes")} (id, title, extra)
      values (gen_random_uuid(), 'deep', ${doc}::jsonb)
    `.execute(on.t.db);
    const filter = encodeURIComponent('{"column":"title","op":"eq","value":"deep"}');
    const { body } = await on.alice.get(`${on.ws}/rows/notes?filter=${filter}`);
    expect(body.items[0].extra).toEqual(JSON.parse(doc));
    expect(body.roundedNumbers).toEqual([
      {
        row: 0,
        column: "extra",
        numbers: [
          { path: "/a/1/b~1c/0/0", number: ID },
          { path: "/d/e/f", number: `-${ID}` },
          { path: "/g/1", number: other },
        ],
      },
    ]);
  });

  test("reads at the same moment each say their own", async () => {
    const reads = Array.from({ length: 60 }, async (_, n) => {
      const title = ["sql", "exact", "bare"][n % 3] as string;
      const filter = encodeURIComponent(
        JSON.stringify({ column: "title", op: "eq", value: title }),
      );
      return { title, body: (await on.alice.get(`${on.ws}/rows/notes?filter=${filter}`)).body };
    });
    for (const { title, body } of await Promise.all(reads)) {
      expect(body.items).toHaveLength(1);
      expect(body.roundedNumbers?.[0].numbers).toEqual(
        title === "exact" ? undefined : [{ path: title === "sql" ? "/id" : "", number: ID }],
      );
    }
  });

  test("a read that fails or is canceled half way leaves nothing for the next on its connection", async () => {
    const url = new URL(sourceDb.connectionString);
    const db = openExternalPostgres({
      host: url.hostname,
      port: Number(url.port),
      database: url.pathname.slice(1),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      readJson: readJsonValue,
    });
    try {
      await db.connection().execute(async (one) => {
        const long = sql`select ${`{"id":${ID}}`}::jsonb as doc, 1 / (900 - n) as n from generate_series(1, 1000) n`;
        await expect(long.execute(one)).rejects.toThrow("division by zero");
        await sql`set statement_timeout = 50`.execute(one);
        const slow = sql`select ${`{"id":${ID}}`}::jsonb as doc, pg_sleep(0.01) from generate_series(1, 1000)`;
        await expect(slow.execute(one)).rejects.toThrow("statement timeout");
        await sql`set statement_timeout = 0`.execute(one);
        const next = await sql<{ doc: object; same: object }>`
          select '{"id": 1}'::jsonb as doc, ${`{"id":${ID}}`}::jsonb as same
        `.execute(one);
        expect(roundedOf(next.rows[0]?.doc)).toEqual([]);
        expect(roundedOf(next.rows[0]?.same)).toEqual(NUMBERS);
      });
    } finally {
      await db.destroy();
    }
  });

  test("nothing is added when no number was rounded", async () => {
    const filter = encodeURIComponent('{"column":"title","op":"eq","value":"exact"}');
    const { body } = await on.alice.get(`${on.ws}/rows/notes?filter=${filter}`);
    expect(Object.keys(body).sort()).toEqual(["items", "nextCursor"]);
  });

  test("one row says it in a header, and so does the answer of a change to another column", async () => {
    const one = await on.t.app.inject({
      url: `/api/v1${on.ws}/row/${id}/notes`,
      headers: on.alice.headers,
    });
    expect(one.headers["volvel-rounded"]).toBe(`/extra/id=${ID}`);
    expect(JSON.parse(one.body).extra).toEqual({ a: 1, id: Number(ID) });
    const changed = await raw("PATCH", `${on.ws}/row/${id}/notes`, '{"amount":2}');
    expect(changed.headers["volvel-rounded"]).toBe(`/extra/id=${ID}`);
    expect(await stored("sql")).toBe(`{"a": 1, "id": ${ID}}`);
  });

  test.each([
    [
      "a table",
      { visual: { table: "notes", filters: [{ column: "title", op: "eq", value: "sql" }] } },
      "extra",
    ],
    ["a query", { sql: "select title, extra from notes where title = 'sql'" }, "extra"],
    ["a data source", { visual: { table: "old/visit", columns: ["doc"] } }, "doc"],
  ])("a widget over %s", async (_, from, column) => {
    const read = await (await on.board(from))();
    expect(read.rows[0][column].id).toBe(Number(ID));
    expect(read.roundedNumbers).toEqual([{ row: 0, column, numbers: NUMBERS }]);
  });

  test("the record of a form", async () => {
    const query = new URLSearchParams({
      of: "interface",
      path: "s",
      page: "edit",
      widget: "f",
      record: id,
    });
    const { body } = await on.alice.get(`${on.ws}/widget-data?${query}`);
    expect(body.inputs.record.record.extra).toEqual({ a: 1, id: Number(ID) });
    expect(body.inputs.record.roundedNumbers).toEqual([
      { row: 0, column: "extra", numbers: NUMBERS },
    ]);
  });

  test("rows of a data source, from both its types of JSON", async () => {
    const { body } = await on.alice.get(`${on.ws}/source-rows/visit/old`);
    expect(body.items[0]).toMatchObject({ doc: { id: Number(ID) }, plain: { id: Number(ID) } });
    expect(body.roundedNumbers).toEqual([
      { row: 0, column: "doc", numbers: NUMBERS },
      { row: 0, column: "plain", numbers: NUMBERS },
    ]);
  });

  test("rows of a data source with a `real` beside the JSON", async () => {
    const { body } = await on.alice.get(`${on.ws}/source-rows/weight/old?sort=n`);
    expect(body.items).toEqual([
      { n: 1, kilos: 0.1, doc: { id: Number("1234567890123456789") } },
      { n: 2, kilos: 16777216, doc: { id: 5 } },
    ]);
    expect(body.roundedNumbers).toEqual([
      { row: 0, column: "doc", numbers: [{ path: "/id", number: "1234567890123456789" }] },
    ]);
  });

  test.skipIf(missing)("rows of a MySQL source", async () => {
    const { body } = await on.alice.get(`${on.ws}/source-rows/things/shop?sort=n`);
    expect(body.items).toEqual([
      { n: 1, doc: { id: Number(ID), é: "ñ" } },
      { n: 2, doc: "12" },
    ]);
    expect(body.roundedNumbers).toEqual([{ row: 0, column: "doc", numbers: NUMBERS }]);
  });

  test("the CSV export has the numbers that the database has", async () => {
    const file = await on.t.app.inject({
      url: `/api/v1${on.ws}/rows-export/notes`,
      headers: on.alice.headers,
    });
    expect(file.body).toContain(`"{""a"":1,""id"":${ID}}"`);
    expect(file.body).toContain(`bare,${ID},`);
  });
});

describe("where a value goes on from the row", () => {
  test("a page's action copies the number that the record has", async () => {
    const answer = await raw(
      "POST",
      `${on.ws}/page-actions`,
      `{"of":"interface","path":"s","page":"edit","widget":"copy","at":"on/click","records":{"this":"${id}"}}`,
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await stored("made")).toBe(`{"a": 1, "id": ${ID}}`);
    const copied = await sql<{ x: string }>`
      select copied::text as x from ${sql.id(workspaceSchema(workspace), "t_notes")} where id = ${id}
    `.execute(on.t.db);
    expect(copied.rows[0]?.x).toBe(`{"a": 1, "id": ${ID}}`);
  });

  test("the result of a query says which numbers it rounded", async () => {
    const text = "select title, extra from notes where title = 'sql'";
    const { body } = await on.alice.post(`${on.ws}/queries/run`, { sql: text });
    expect(body.rows[0][1].id).toBe(Number(ID));
    expect(body.roundedNumbers).toEqual([{ row: 0, column: "extra", numbers: NUMBERS }]);
    // Whose a number is cannot be said of two columns with one name.
    const twice = await on.alice.post(`${on.ws}/queries/run`, {
      sql: "select extra as x, copied as x from notes where title = 'sql'",
    });
    expect(twice.body.roundedNumbers[0]).toEqual({ row: 0, column: "x", numbers: [], more: true });
  });

  test("the assistant is given the number as text, or told that the value is left out", async () => {
    const caller = {
      principal: { type: "member", id: "0190a6f0-0000-7000-8000-000000000001" },
      allowed: async () => true,
      allowedMany: async (_: string, all: unknown[]) => all.map(() => true),
      authorize: async () => {},
      mutate: async () => ({ allowed: true }),
    };
    const tools = await readTools(
      on.t.kernel,
      caller as unknown as Parameters<typeof readTools>[1],
      { id: workspace, tenantId: on.ws.split("/")[2], slug: "dev" } as Parameters<
        typeof readTools
      >[2],
    );
    const given = await tools
      .find((one) => one.name === "read_rows")
      ?.call({ table: "notes", filter: { column: "title", op: "eq", value: "sql" } });
    expect(JSON.stringify(given)).toContain(`"id":"${ID}"`);
    await sql`
      insert into ${sql.id(workspaceSchema(workspace), "t_notes")} (id, title, extra)
      values (gen_random_uuid(), 'many', ${`[${Array(1500).fill(ID).join()}]`}::jsonb)
    `.execute(on.t.db);
    const many = (await tools
      .find((one) => one.name === "read_rows")
      ?.call({
        table: "notes",
        filter: { column: "title", op: "eq", value: "many" },
      })) as unknown as { rows: object[]; leftOut: string };
    expect(many.rows[0]).not.toHaveProperty("extra");
    expect(many.leftOut).toMatch(/^Some values of `extra` are left out/);
  });
});

test("a change that says what it was made from compares each digit of a long number", async () => {
  const next = "1234567890123456790";
  // Both are one double: read as numbers, nothing was changed.
  expect(Number(ID)).toBe(Number(next));
  const to = JSON.stringify({ id: "new" });
  const holds = (json: string) =>
    sql`update ${sql.id(workspaceSchema(workspace), "t_notes")} set extra = ${json}::jsonb where id = ${id}`.execute(
      on.t.db,
    );
  const change = (values: string, from: string) =>
    raw(
      "POST",
      `${on.ws}/row-changes/${id}/notes`,
      `{"values": {"extra": ${values}}, "from": {"extra": ${from}}}`,
    );
  const before = `{"a": 1, "id": ${ID}}`;
  for (const [is, was, same] of [
    [before, before, true],
    [before, `{"id": ${ID}, "a": 1}`, true],
    [`{"a": 1, "id": ${next}}`, before, false],
    [`{"a": 2, "id": ${ID}}`, before, false],
    [`{"a": 1, "id": ${Number(ID)}}`, before, false],
    [next, ID, false],
    [ID, ID, true],
    // As the API gave it, with its number rounded: all that can be compared is the double.
    [before, JSON.stringify(JSON.parse(before)), true],
  ] as const) {
    await holds(is);
    const answer = await change(to, was);
    expect([answer.status, is, was]).toEqual([same ? 200 : 409, is, was]);
    if (!same) expect(answer.body.code).toBe("row_changed");
  }
  // What someone else wrote is not "the value that is sent" because its double is the same.
  await holds(`{"id": ${next}}`);
  expect((await change(JSON.stringify({ id: Number(ID) }), '{"id": 1}')).status).toBe(409);
  // A new value with such a number is refused, and one in `from` is not.
  const refused = await change(`{"id": ${ID}}`, `{"id": ${next}}`);
  expect(refused.status).toBe(400);
  expect(refused.body.errors[0].path).toBe("/values/extra/id");
  await holds(before);
});

test("a change that says what it was made from keeps a long number, and names it", async () => {
  const before = `{"a": 1, "id": ${ID}}`;
  const table = sql.id(workspaceSchema(workspace), "t_notes");
  const reset = () =>
    sql`update ${table} set extra = ${before}::jsonb where id = ${id}`.execute(on.t.db);
  await reset();
  await sql
    .raw(`insert into visit values (8, '${before}', '{}')`)
    .execute(source.router.platform());
  for (const [path, column] of [
    [`row-changes/${id}/notes`, "extra"],
    ["source-row-changes/visit/8/old", "doc"],
  ] as const) {
    const payload = JSON.stringify({
      values: { [column]: { a: 2, id: Number(ID) } },
      from: { [column]: JSON.parse(before) },
    });
    const answer = await raw("POST", `${on.ws}/${path}`, payload);
    expect([path, answer.status]).toEqual([path, 200]);
    expect(answer.headers["volvel-kept"]).toBe(`/${column}/id=${ID}`);
    // The row has other columns with such a number too.
    expect(answer.headers["volvel-rounded"]).toContain(`/${column}/id=${ID}`);
  }
  await reset();
});

test("a change that is saved is answered, whatever the keys of its JSON are", async () => {
  await sql
    .raw(`insert into visit values (7, '{}', '{"\\ud800": ${ID}}')`)
    .execute(source.router.platform());
  const answer = await raw("PATCH", `${on.ws}/source-row/visit/7/old`, '{"doc":{"saved":true}}');
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  expect(answer.headers["volvel-rounded"]).toBe("/plain=...");
});

describe("a body that would store another number is refused", () => {
  const said = (path: string) => [
    {
      path,
      message: `The number ${ID} has too many digits to save as a number. To save it as text, put it in quotes.`,
    },
  ];
  test.each([
    [
      "one row",
      "POST",
      () => `${on.ws}/rows/notes`,
      `{"title":"new","extra":{"id":${ID}}}`,
      "/extra/id",
    ],
    [
      "rows",
      "POST",
      () => `${on.ws}/rows/notes`,
      `{"rows":[{"title":"new"},{"title":"new","extra":[${ID}]}]}`,
      "/rows/1/extra/0",
    ],
    [
      "the value itself",
      "POST",
      () => `${on.ws}/rows/notes`,
      `{"title":"new","extra":${ID}}`,
      "/extra",
    ],
    [
      "a change",
      "PATCH",
      () => `${on.ws}/row/${id}/notes`,
      `{"extra":{"id":${ID},"a":2}}`,
      "/extra/id",
    ],
    [
      "a row of a data source",
      "POST",
      () => `${on.ws}/source-rows/visit/old`,
      `{"visit_no":2,"doc":{"id":${ID}}}`,
      "/doc/id",
    ],
    [
      "a change in a data source",
      "PATCH",
      () => `${on.ws}/source-row/visit/1/old`,
      `{"doc":{"id":${ID}}}`,
      "/doc/id",
    ],
    [
      "a form",
      "POST",
      () => `${on.ws}/page-actions`,
      () =>
        `{"of":"interface","path":"s","page":"edit","widget":"f","at":"config/submit","records":{"this":"${id}"},"inputs":{"extra":{"id":${ID}}}}`,
      "/inputs/extra/id",
    ],
  ] as const)("%s", async (_, method, url, body, path) => {
    const answer = await raw(method, url(), typeof body === "string" ? body : body());
    expect(answer.status, JSON.stringify(answer.body)).toBe(400);
    expect(answer.body.errors).toEqual(said(path));
    expect(await stored("new")).toBeUndefined();
    expect(await stored("sql")).toBe(`{"a": 1, "id": ${ID}}`);
  });

  test("the whole of an input for a json column, and a number with an exponent no double has", async () => {
    const form = (extra: string) =>
      raw(
        "POST",
        `${on.ws}/page-actions`,
        `{"of":"interface","path":"s","page":"edit","widget":"f","at":"config/submit","records":{"this":"${id}"},"inputs":{"extra":${extra}}}`,
      );
    expect((await form(ID)).body.errors).toEqual(said("/inputs/extra"));
    const large = await form('{"a":1e400}');
    expect(large.status).toBe(400);
    expect(large.body.errors[0].message).toMatch(/1e400 is larger than/);
    expect(await stored("sql")).toBe(`{"a": 1, "id": ${ID}}`);
  });

  test("the check of numbers has limits", async () => {
    const many = Array(20_000).fill(ID).join();
    const body = `{"title":"new","extra":[${many}]}`;
    const start = performance.now();
    const answer = await raw("POST", `${on.ws}/rows/notes`, body);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(answer.status).toBe(400);
    expect(answer.body.errors).toHaveLength(101);
    // A number in another column is not the check's.
    const other = await raw(
      "POST",
      `${on.ws}/rows/notes`,
      `{"title":"other","amount":0.${"1".repeat(30)}}`,
    );
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    const stranger = await on.t.app.inject({
      method: "POST",
      url: `/api/v1${on.ws}/page-actions`,
      headers: { "content-type": "application/json" },
      payload: `{"of":"interface","path":"s","page":"edit","widget":"f","at":"config/submit","inputs":{"extra":[${ID}]}}`,
    });
    expect([401, 403, 404]).toContain(stranger.statusCode);
  });

  test("the same number as text is taken, and so is each number that is not changed", async () => {
    const body = `{"title":"kept","extra":{"id":"${ID}","a":1.0,"b":1e2,"c":0.1,"d":${Number(ID)}}}`;
    const answer = await raw("POST", `${on.ws}/rows/notes`, body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    expect(JSON.parse((await stored("kept")) ?? "")).toEqual(JSON.parse(body).extra);
  });
});
