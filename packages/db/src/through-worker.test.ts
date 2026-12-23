import { sql } from "kysely";
import { describe, expect, test } from "vitest";
import { isRelayed, type RelayedStatement, relayedDb } from "./relayed.js";
import { answerRows, endedEarly, workerStatement } from "./through-worker.js";

/**
 * A source only workers reach, as the row layer reads it (decision 0024, #594): statements compiled
 * here in the source's dialect and relayed to a worker; its text turned back into what the
 * engine's own driver gives.
 */
describe("a database read through a worker", () => {
  test("is known as relayed, and sends only a SELECT, with values JSON carries", async () => {
    const sent: unknown[] = [];
    const db = relayedDb("postgres", async (statement: RelayedStatement) => {
      sent.push(workerStatement(statement));
      return [];
    });
    expect(isRelayed(db)).toBe(true);
    expect(isRelayed({} as never)).toBe(false);
    await sql`select ${sql.ref("n")} from t where at > ${new Date("2026-03-01T00:00:00Z")} and n = ${10n}`.execute(
      db,
    );
    expect(sent).toEqual([
      {
        sql: 'select "n" from t where at > $1 and n = $2',
        parameters: ["2026-03-01T00:00:00.000Z", "10"],
      },
    ]);
    await expect(sql`delete from t`.execute(db)).rejects.toThrow(
      "A data source reached only through workers is only read.",
    );
  });

  test("an answer that stopped at the worker's limit is marked so", () => {
    const answer = { columns: ["n"], types: [{ type: 23 }], rows: [["1"]] };
    expect(endedEarly(answerRows("postgres", { ...answer, more: true }))).toBe(true);
    expect(endedEarly(answerRows("postgres", { ...answer, more: false }))).toBe(false);
  });

  test("JSON is read by the reader it is given, in Postgres and MySQL, and a cut value is not", () => {
    const readJson = (text: string) => ({ read: text });
    const of = (engine: "postgres" | "mysql", type: number) =>
      answerRows(
        engine,
        {
          columns: ["j"],
          types: [{ type }],
          rows: [["[1]"], ["[1,2"]],
          more: false,
          cut: [[1, 0, 9]],
        },
        readJson,
      );
    const read = [{ j: { read: "[1]" } }, { j: "[1,2… (cut: 9 characters in all)" }];
    expect(of("postgres", 114)).toEqual(read);
    expect(of("postgres", 3802)).toEqual(read);
    expect(of("mysql", 245)).toEqual(read);
  });

  test("Postgres's text is read by its type, as pg reads it, and a cut value says so", () => {
    const rows = answerRows("postgres", {
      columns: ["big", "yes", "at", "j", "day", "long", "n"],
      types: [
        { type: 20 },
        { type: 16 },
        { type: 1184 },
        { type: 3802 },
        { type: 25 },
        { type: 25 },
        { type: 23 },
      ],
      rows: [
        ["9007199254740993", "t", "2026-03-01 10:00:00+00", '{"a":1}', "2026-03-01", "xx", "7"],
      ],
      more: false,
      cut: [[0, 5, 40000]],
    });
    expect(rows).toEqual([
      {
        big: "9007199254740993",
        yes: true,
        at: new Date("2026-03-01T10:00:00.000Z"),
        j: { a: 1 },
        day: "2026-03-01",
        long: "xx… (cut: 40,000 characters in all)",
        n: 7,
      },
    ]);
  });

  test("MySQL's text is read as the instance's own pool reads it", () => {
    const rows = answerRows("mysql", {
      columns: ["flag", "tiny", "bit", "at", "zero", "j", "price"],
      types: [
        { type: 1, length: 1 },
        { type: 1, length: 4 },
        { type: 16, length: 1 },
        { type: 12, length: 26 },
        { type: 10, length: 10 },
        { type: 245, length: 0 },
        { type: 246, length: 12 },
      ],
      rows: [["1", "5", "0", "2026-03-01 08:00:00.000000", "0000-00-00", "[1]", "4.50"]],
      more: false,
    });
    expect(rows).toEqual([
      {
        flag: true,
        tiny: "5",
        bit: false,
        at: "2026-03-01T08:00:00.000000Z",
        zero: null,
        j: [1],
        price: "4.50",
      },
    ]);
  });
});
