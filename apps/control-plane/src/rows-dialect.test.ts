import { readFileSync } from "node:fs";
import { type CompiledQuery, openExternalPostgres, sql } from "@volvel/db";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ROW_DIALECTS, type RowDialect, type RowFailure } from "./kernel/data/dialect.js";
import { postgresDialect } from "./kernel/data/dialects/postgres.js";
import {
  aggregateRows,
  type ColumnMeta,
  countRows,
  deleteRow,
  deleteRows,
  findRows,
  getRow,
  insertRows,
  type RowTarget,
  translate,
  updateRow,
} from "./kernel/data/rows.js";
import { HttpError } from "./kernel/errors.js";

// The row layer speaks to each database through a dialect (decision 0023 §8, #589). These tests
// hold it to that: a dialect that writes no Postgres gets statements with no Postgres in them, a
// write to an engine this version only reads is refused before any SQL, and each engine's refusals
// come back in the same words.

vi.mock("@volvel/db", async (original) => ({
  ...(await original<typeof import("@volvel/db")>()),
  newId: () => "00000000-0000-7000-8000-00000000000a",
}));

const nowhere = openExternalPostgres({ host: "127.0.0.1", port: 1, database: "x", user: "x" });
afterAll(() => nowhere.destroy());

function recording() {
  const sent: string[] = [];
  const executor = nowhere.getExecutor();
  const db = {
    getExecutor: () =>
      new Proxy(executor, {
        get(target, property, receiver) {
          if (property === "executeQuery")
            return async (compiled: CompiledQuery) => {
              sent.push(compiled.sql.replace(/\s+/g, " ").trim());
              return { rows: [{}], numAffectedRows: 1n };
            };
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
  };
  // biome-ignore lint/suspicious/noExplicitAny: stands in for a Kysely of any table
  return { db: db as any, sent };
}

const meta = (name: string, type: string, more: Partial<ColumnMeta> = {}): ColumnMeta => ({
  name,
  physicalName: name,
  type,
  required: false,
  hasDefault: false,
  writable: true,
  ...more,
});

const ID = "0190a6f0-0000-7000-8000-000000000001";

/** Postgres's own words, each a mark the stub's statements must not hold. */
const POSTGRES = [
  /ilike/i,
  /::/,
  /\breturning\b/i,
  /date_trunc/i,
  /nulls last/i,
  /= any \(/i,
  /@>/,
  /timestamptz/i,
  /count\(\*\)/i,
  /set_config/i,
  /\blimit\b/i,
  /\boffset\b/i,
  /\btrue\b/i,
];

/** A dialect that writes a mark for each piece, so a statement shows what the row layer asked for. */
const stub: RowDialect = {
  connector: "mysql",
  selected: (column) =>
    sql`STUB_SELECTED(${sql.ref(column.physicalName)}) as ${sql.id(column.name)}`,
  text: (ref) => sql`STUB_TEXT(${ref})`,
  always: () => sql`STUB_ALWAYS`,
  contains: (ref, text) => sql`STUB_CONTAINS(${ref}, ${text})`,
  lacks: (ref, text) => sql`STUB_LACKS(${ref}, ${text})`,
  notIn: (ref, rows) => sql`STUB_NOT_IN(${ref}, ${rows})`,
  among: (ref, values, type) => sql`STUB_AMONG(${ref}, ${values}, ${type})`,
  holds: (ref, value) => sql`STUB_HOLDS(${ref}, ${value})`,
  order: (ref, descending) => sql`STUB_ORDER(${ref}, ${descending ? 1 : 0})`,
  page: (limit, offset) => sql`STUB_PAGE(${limit}, ${offset ?? null})`,
  time: (value) => ({ from: sql`STUB_FROM(${value})`, to: sql`STUB_TO(${value})` }),
  number: (text) => sql`STUB_NUMBER(${text})`,
  bucket: (unit, ref, type) => sql`STUB_BUCKET(${unit}, ${ref}, ${type})`,
  groupBy: (groups) => sql`STUB_GROUP(${sql.join(groups.map((group) => group.expression))})`,
  count: () => sql`STUB_COUNT()`,
  async limited(_db, _ms, run) {
    return run();
  },
  failure: (error) =>
    (error as { errno?: number }).errno === 1062
      ? { kind: "unique", column: "sku" }
      : (error as { errno?: number }).errno === 3024
        ? { kind: "timeout" }
        : undefined,
  maxParameters: 65_535,
};

const shop: RowTarget = {
  name: "orders",
  schema: "shop",
  table: "orders",
  key: "id",
  connector: "mysql",
  managed: false,
  policy: { type: "open" },
  resourceId: null,
  writes: { insert: true, update: true, delete: true },
  columns: [
    meta("id", "integer", { required: true, hasDefault: true }),
    meta("sku", "text", { values: ["a"], retired: ["b"] }),
    meta("placed", "timestamp"),
    meta("due", "date"),
    meta("total", "number"),
    meta("tags", "enum_list", { values: ["a"] }),
    meta("customer", "reference", { references: "customers" }),
    meta("shape", "geometry", { writable: false }),
  ],
};

describe("the row layer through a dialect", () => {
  afterEach(() => {
    delete ROW_DIALECTS.mysql;
  });

  it("holds no Postgres of its own: every engine-specific piece comes from the dialect", async () => {
    ROW_DIALECTS.mysql = stub;
    const { db, sent } = recording();
    await findRows(db, shop);
    await findRows(db, shop, {
      filter: {
        and: [
          { column: "sku", op: "contains", value: "50%" },
          { column: "sku", op: "not_contains", value: "x" },
          { column: "placed", op: "in", value: ["2026-01-01T00:00:00Z"] },
          { column: "placed", op: "gt", value: "2026-01-01T00:00:00Z" },
          { column: "tags", op: "has", value: "a" },
          { column: "customer", op: "not_contains", value: "acme" },
          { column: "customer", op: "in", value: ["ACME", ID] },
        ],
      },
      pointed: { customer: { schema: "shop", table: "customers", key: "code", display: "name" } },
      sort: ["-placed"],
      limit: 10,
      offset: 20,
    });
    await findRows(db, shop, { sort: ["placed"], after: ["2026-01-01 00:00:00.5", "7"] });
    await findRows(db, { ...shop, key: null });
    await aggregateRows(db, shop, {
      group: [
        { column: "placed", bucket: "week" },
        { column: "due", bucket: "month" },
      ],
      measures: [{ fn: "count" }, { fn: "min", column: "due" }, { fn: "sum", column: "total" }],
      sort: ["-count"],
    });
    await getRow(db, shop, "7");
    await countRows(db, shop);
    expect(sent).toHaveLength(7);
    for (const statement of sent)
      for (const word of POSTGRES) expect(statement, `${word} in ${statement}`).not.toMatch(word);
    const all = sent.join("\n");
    for (const piece of [
      "STUB_SELECTED",
      "STUB_TEXT",
      "STUB_ALWAYS",
      "STUB_CONTAINS",
      "STUB_LACKS",
      "STUB_NOT_IN",
      "STUB_AMONG",
      "STUB_HOLDS",
      "STUB_ORDER",
      "STUB_PAGE",
      "STUB_FROM",
      "STUB_TO",
      "STUB_BUCKET",
      "STUB_GROUP",
      "STUB_COUNT",
    ])
      expect(all).toContain(piece);
  });

  it("refuses a write to an engine this version only reads, before any SQL", async () => {
    ROW_DIALECTS.mysql = stub;
    const { db, sent } = recording();
    const writes = [
      () => insertRows(db, shop, [{ sku: "a" }], { principalId: null, all: true }),
      () => insertRows(db, shop, [], { principalId: null, all: true }),
      () => updateRow(db, shop, "7", { sku: "b" }),
      () => updateRow(db, shop, "7", {}),
      () => deleteRow(db, shop, "7"),
      () => deleteRows(db, shop, ["7", "8"]),
    ];
    for (const write of writes) {
      const refusal = await write().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(HttpError);
      expect(refusal).toMatchObject({
        statusCode: 409,
        problemCode: "source_read_only",
        message: "Volvel reads MySQL sources and does not write to them.",
      });
    }
    expect(sent).toEqual([]);
  });

  it("refuses to read an engine this version has no dialect for, before any SQL", async () => {
    const { db, sent } = recording();
    // Every engine has one in this version: one taken away stands for an engine it does not read.
    const sqlserver = ROW_DIALECTS.sqlserver;
    delete ROW_DIALECTS.sqlserver;
    try {
      await expect(findRows(db, { ...shop, connector: "sqlserver" })).rejects.toMatchObject({
        statusCode: 409,
        problemCode: "source_unsupported",
        message: "This version of Volvel does not read SQL Server sources.",
      });
    } finally {
      if (sqlserver) ROW_DIALECTS.sqlserver = sqlserver;
    }
    expect(sent).toEqual([]);
  });

  it("answers each engine's refusals in the same words", () => {
    const words = (error: unknown, dialect: RowDialect, timeoutMs?: number) => {
      const answer = translate(error, timeoutMs, dialect);
      return answer instanceof HttpError
        ? [answer.statusCode, answer.problemCode, answer.message]
        : answer;
    };
    expect(words({ errno: 1062 }, stub)).toEqual(
      words({ code: "23505", detail: "Key (sku)=(a) already exists." }, postgresDialect),
    );
    expect(words({ errno: 3024 }, stub, 15_000)).toEqual(
      words({ code: "57014" }, postgresDialect, 15_000),
    );
  });

  // `withData` sets its session with `set_config`: it runs on the platform's own Postgres, where
  // every workspace table is, never on a source.
  it("the row layer's source names no Postgres literal outside the Postgres dialect", () => {
    const source = readFileSync(new URL("./kernel/data/rows.ts", import.meta.url), "utf8");
    for (const word of [
      /ilike/i,
      /::/,
      /\breturning\b/i,
      /date_trunc/i,
      /nulls last/i,
      /= any/i,
      /@>/,
      /timestamptz/i,
      /jsonb/i,
      /count\(\*\)/i,
      /"(57014|23505|23503|23502|23514|42501|08P01)"/,
    ])
      expect(source).not.toMatch(word);
  });
});

describe("Postgres's dialect", () => {
  it("keeps translate's words for each of Postgres's codes", () => {
    const answer = (error: object, timeoutMs?: number) => {
      const translated = translate(error, timeoutMs);
      return translated instanceof HttpError
        ? [translated.statusCode, translated.problemCode, translated.message]
        : translated === error
          ? "unchanged"
          : translated;
    };
    expect(answer({ code: "57014" }, 15_000)).toEqual([
      422,
      "too_slow",
      "This took longer than 15 seconds and was stopped. Narrow the filter, or add an index on the columns it filters and sorts by.",
    ]);
    expect(answer({ code: "57014" })).toBe("unchanged");
    expect(
      answer({ code: "42501", message: "new row violates row-level security policy" }),
    ).toEqual([
      403,
      "forbidden",
      "This table's policy only lets you write rows you own, or rows its rules give you.",
    ]);
    expect(answer({ code: "42501", message: "permission denied for table t" })).toBe("unchanged");
    expect(answer({ code: "23505", detail: "Key (email)=(a@b.c) already exists." })).toEqual([
      409,
      "conflict",
      'Another row already has that value for "email".',
    ]);
    expect(answer({ code: "23505" })).toEqual([
      409,
      "conflict",
      "Another row already has that value.",
    ]);
    expect(
      answer({ code: "23503", detail: 'Key (id)=(1) is still referenced from table "x".' }),
    ).toEqual([409, "conflict", "Another row still refers to this one."]);
    expect(answer({ code: "23503", detail: "Key (x)=(1) is not present." })).toEqual([
      409,
      "conflict",
      "A reference points to a row that does not exist.",
    ]);
    expect(answer({ code: "23502", column: "title" })).toEqual([
      400,
      "bad_request",
      'A value is required for "title".',
    ]);
    expect(answer({ code: "23502" })).toEqual([
      400,
      "bad_request",
      'A value is required for "a column".',
    ]);
    for (const code of ["22P02", "22007", "22008", "22003"])
      expect(answer({ code })).toEqual([400, "bad_request", "A value does not fit its column."]);
    for (const code of ["22021", "22P05"])
      expect(answer({ code })).toEqual([
        400,
        "bad_request",
        "A value holds a character that cannot be stored.",
      ]);
    for (const code of ["54000", "54001"])
      expect(answer({ code })).toEqual([
        400,
        "bad_request",
        "A value is too long for a column that is unique or indexed. Shorten it, or take the rule off the column.",
      ]);
    expect(answer({ code: "08P01" })).toEqual([
      400,
      "bad_request",
      "The request holds more values than one statement can carry. Send fewer rows.",
    ]);
    expect(answer({ code: "23514", constraint: "x" })).toBe("unchanged");
    expect(answer({ code: "42P01" })).toBe("unchanged");
  });

  it("classifies the codes a write's constraint names come from", () => {
    const kinds: [object, RowFailure | undefined][] = [
      [
        { code: "23514", constraint: "nn_t_a" },
        { kind: "check", constraint: "nn_t_a" },
      ],
      [
        { code: "23505", constraint: "uq_t_a", detail: "Key (a)=(1) already exists." },
        { kind: "unique", column: "a", constraint: "uq_t_a" },
      ],
      [{ code: "XX000" }, undefined],
    ];
    for (const [error, kind] of kinds) expect(postgresDialect.failure(error)).toEqual(kind);
  });

  it("upserts with on conflict, giving the rows back", async () => {
    const { db, sent } = recording();
    const target: RowTarget = {
      name: "prices",
      schema: "public",
      table: "prices",
      key: "sku",
      managed: false,
      policy: { type: "open" },
      resourceId: null,
      columns: [
        meta("sku", "text", { required: true }),
        meta("price", "number"),
        meta("tags", "json"),
      ],
    };
    const [sku, price, tags] = target.columns as [ColumnMeta, ColumnMeta, ColumnMeta];
    await postgresDialect.write?.upsert(
      db,
      target,
      [
        new Map<ColumnMeta, unknown>([
          [sku, "a"],
          [price, 2],
          [tags, "[1]"],
        ]),
      ],
      sku,
    );
    expect(sent).toEqual([
      'insert into "public"."prices" ("sku", "price", "tags") values ($1, $2, $3::jsonb) on conflict ("sku") do update set "price" = excluded."price", "tags" = excluded."tags" returning "sku" as "sku", "price" as "price", "tags" as "tags"',
    ]);
  });
});
