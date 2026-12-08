import { describe, expect, test } from "vitest";
import { readSource, type SourceCheck } from "./read-source.js";
import type { SelectAnswer, ServedPostgres } from "./source.js";

/**
 * A `read-source` task's check (decision 0024 §7), on the dev stack's Postgres (or
 * TEST_DATABASE_URL's): reached, with how long it took, or the source's own words, never an
 * error of the task.
 */
const adminUrl = new URL(
  process.env.TEST_DATABASE_URL ?? "postgres://platform:platform@localhost:54329/platform",
);
const served: ServedPostgres = {
  connector: "postgres",
  host: adminUrl.hostname,
  port: Number(adminUrl.port || 5432),
  database: adminUrl.pathname.slice(1),
  user: decodeURIComponent(adminUrl.username),
  password: decodeURIComponent(adminUrl.password),
  schema: "public",
  ssl: false,
};

describe("a read-source task", () => {
  test("a check of a source that answers is reached, with its time", async () => {
    const found = (await readSource({ op: "check", source: "records" }, served, {})) as SourceCheck;
    expect(found.ok).toBe(true);
    expect(found.latencyMs).toBeGreaterThanOrEqual(0);
  });

  test("a check of a source that refuses is the source's words, not a failed task", async () => {
    const found = (await readSource(
      { op: "check", source: "records" },
      { ...served, password: "not-the-password" },
      {},
    )) as SourceCheck;
    expect(found.ok).toBe(false);
    expect(found.problem).toContain("records");
  });

  test("a read this worker does not know is refused, saying to match the control plane's release", async () => {
    await expect(readSource({ op: "sum", source: "records" }, served, {})).rejects.toThrow(
      'This worker does not do the read "sum" of a data source.',
    );
  });

  /** A `select` of the statement, as the control plane sends it. */
  const select = (sql: string, more: Record<string, unknown> = {}) =>
    readSource(
      { op: "select", source: "records", table: "visit", sql, parameters: [], ...more },
      served,
      {},
    ) as Promise<SelectAnswer>;

  test("a select runs the statement it carries, read-only, and answers its rows as text", async () => {
    const found = await select(
      "select n as visit_no, n % 2 = 0 as even, now() as at from generate_series(1, $1::int) as n",
      { parameters: [3], rows: 10 },
    );
    expect(found.columns).toEqual(["visit_no", "even", "at"]);
    expect(found.more).toBe(false);
    expect(found.rows.map((row) => row.slice(0, 2))).toEqual([
      ["1", "f"],
      ["2", "t"],
      ["3", "f"],
    ]);
    // Every value as Postgres's text, in UTC: no Date, no number.
    expect(found.rows[0]?.[2]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?\+00$/);
  });

  test("an answer names each column's type, and cuts a value past 16 KB, saying so (#594)", async () => {
    const found = await select(
      "select repeat('n', 20000) as note, 9007199254740993::int8 as big, '{\"a\":1}'::jsonb as extra, true as paid",
    );
    // Postgres's OIDs: text, int8, jsonb, bool.
    expect(found.types).toEqual([{ type: 25 }, { type: 20 }, { type: 3802 }, { type: 16 }]);
    expect(found.rows[0]?.[0]).toHaveLength(16 * 1024);
    expect(found.rows[0]?.slice(1)).toEqual(["9007199254740993", '{"a": 1}', "t"]);
    expect(found.cut).toEqual([[0, 0, 20000]]);
    // Asked for less, it cuts there; nothing long, nothing is said.
    const asked = await select("select repeat('n', 100) as note", { value: 10 });
    expect(asked.rows).toEqual([["nnnnnnnnnn"]]);
    expect(asked.cut).toEqual([[0, 0, 100]]);
    expect((await select("select 'short' as note")).cut).toBeUndefined();
  });

  test("an answer stops before the row that would pass its rows or its bytes, and says there were more", async () => {
    const notes = "select repeat('x', 1000) as note from generate_series(1, 50)";
    const ten = await select(notes, { rows: 10 });
    expect(ten.rows).toHaveLength(10);
    expect(ten.more).toBe(true);
    const all = await select(notes, { rows: 100 });
    expect(all.rows).toHaveLength(50);
    expect(all.more).toBe(false);
    const cut = await select(notes, { rows: 100, bytes: 5_000 });
    expect(cut.rows).toHaveLength(4);
    expect(cut.more).toBe(true);
    // Never more than 200 rows and the one that says there are more, whatever is asked.
    const many = await select("select n from generate_series(1, 500) as n", { rows: 100_000 });
    expect(many.rows).toHaveLength(201);
    expect(many.more).toBe(true);
  });

  test("nothing a select runs can write: its transaction is read-only", async () => {
    await expect(select("create table vx_should_not_exist (id int)")).rejects.toThrow(
      'The data source "records" only lets its user read.',
    );
  });

  test("a table gone since it was described is said in the source's words", async () => {
    await expect(select('select * from "public"."vx_gone"', { table: "vx_gone" })).rejects.toThrow(
      'The table vx_gone of the data source "records", or one of its columns, is gone',
    );
  });
});
