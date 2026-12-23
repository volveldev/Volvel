import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { parse } from "pgsql-parser";
import { describe, expect, test } from "vitest";
import { type CheckedQuery, checkQuery, QueryRefused, textToCheck, writtenAgain } from "./parse.js";
import { anyQuery, TABLES } from "./testing/queries.js";

const scope = { schema: "q_w1", tables: new Set(TABLES) };

/** The answer for a query, or nothing when it is refused, which is the only way to say no. */
async function checked(query: Parameters<typeof checkQuery>[0]): Promise<CheckedQuery | undefined> {
  try {
    return await checkQuery(query, scope);
  } catch (error) {
    expect(error).toBeInstanceOf(QueryRefused);
    expect((error as Error).message).not.toBe("");
    // That it is not written as it was read is a fault of the writer, not of the query.
    expect((error as Error).message).not.toContain("does not read the same");
    return undefined;
  }
}

const PLACE = /^(location|stmt_location|stmt_len|name_location|(rexpr_)?list_(start|end))$/;
/** What Postgres reads in SQL, without the places in its text. */
const readAs = async (sql: string) =>
  JSON.parse(
    JSON.stringify(await parse(sql), (key, value) => (PLACE.test(key) ? undefined : value)),
  );

/** What an answer says, without the places in the text: those move as it is written again. */
const said = (answer: CheckedQuery | undefined) =>
  answer && {
    sql: textToCheck(answer.sql),
    tables: answer.tables,
    reads: answer.reads.map((one) => one.name),
    parameters: answer.parameters,
    columns: answer.columns?.map((one) => [one.name, one.named]),
  };

describe("a query that is accepted is accepted again as Volvel writes it", () => {
  test(
    "with the same SQL, tables, reads, parameters and columns",
    () =>
      fc.assert(
        fc.asyncProperty(anyQuery, async (query) => {
          const first = await checked(query);
          if (!first) return;
          // As its tables are named: the SQL that runs names their schema, which a query may not.
          const again = await writtenAgain(query);
          expect(await readAs(textToCheck(again))).toEqual(await readAs(query));
          expect(said(await checked(again))).toEqual(said(first));
          expect(textToCheck(await writtenAgain(again))).toBe(textToCheck(again));
        }),
        runs(200),
      ),
    PROPERTY_TIMEOUT,
  );
});
