import { describe, expect, test } from "vitest";
import { type MysqlType, mysqlTextSql, sourceColumnType, sourceTypeLine } from "./source-types.js";

const mysql = (type: string, columnType = type, charset?: string): MysqlType => ({
  connector: "mysql",
  type,
  columnType,
  ...(charset ? { charset } : {}),
});

/** MySQL's half of the one type map (decision 0023 §7): one answer for each type. */
describe("the one type map, for a MySQL column", () => {
  test("tinyint(1) is a boolean, read as whether it is not 0", () => {
    const column = mysql("tinyint", "tinyint(1)");
    expect(sourceColumnType(column)).toEqual({ type: "boolean" });
    expect(mysqlTextSql(column, "`f`")).toBe("(`f` <> 0)");
    expect(sourceColumnType(mysql("tinyint", "tinyint(1) unsigned"))).toEqual({ type: "boolean" });
  });

  test.each([
    ["tinyint", "tinyint"],
    ["tinyint", "tinyint(4)"],
    ["smallint", "smallint unsigned"],
    ["mediumint", "mediumint"],
    ["int", "int"],
    ["int", "int unsigned"],
    ["bigint", "bigint"],
    ["year", "year"],
  ])("%s (%s) is an integer, taken as sent", (type, columnType) => {
    const column = mysql(type, columnType);
    expect(sourceColumnType(column)).toEqual({ type: "integer" });
    expect(mysqlTextSql(column, "`n`")).toBe("`n`");
  });

  test("bigint unsigned is an integer, and the review says a value past 2^63 - 1 is refused", () => {
    const column = mysql("bigint", "bigint unsigned");
    const answer = sourceColumnType(column);
    expect(answer).toEqual({ type: "integer", note: "unsigned" });
    // Sent as its text, every digit kept: the platform's cast refuses one past bigint's range.
    expect(mysqlTextSql(column, "`n`")).toBe("`n`");
    expect(sourceTypeLine("n", column, answer)).toBe(
      "`n` is bigint unsigned, kept as an integer: a value above 9223372036854775807 is refused, and the refusal names its row's key.",
    );
  });

  test("decimal is a number, with the review's line about its digits", () => {
    const column = mysql("decimal", "decimal(38,10)");
    const answer = sourceColumnType(column);
    expect(answer).toEqual({ type: "number", note: "numeric" });
    expect(sourceTypeLine("price", column, answer)).toMatch(/15 significant digits/);
  });

  test("float and double are numbers, a float read as the double it is", () => {
    expect(sourceColumnType(mysql("double"))).toEqual({ type: "number" });
    expect(mysqlTextSql(mysql("double"), "`x`")).toBe("`x`");
    expect(sourceColumnType(mysql("float"))).toEqual({ type: "number" });
    expect(mysqlTextSql(mysql("float"), "`x`")).toBe("(`x` + 0e0)");
  });

  test("bit(1) is a boolean and bit(n) an integer, both read as unsigned", () => {
    expect(sourceColumnType(mysql("bit", "bit(1)"))).toEqual({ type: "boolean" });
    expect(sourceColumnType(mysql("bit", "bit(12)"))).toEqual({ type: "integer" });
    expect(mysqlTextSql(mysql("bit", "bit(12)"), "`b`")).toBe("cast(`b` as unsigned)");
  });

  test.each(["char", "varchar", "tinytext", "text", "mediumtext", "longtext"])(
    "%s in utf8mb4 is text, taken as sent",
    (type) => {
      const column = mysql(type, type, "utf8mb4");
      expect(sourceColumnType(column)).toEqual({ type: "text" });
      expect(mysqlTextSql(column, "`t`")).toBe("`t`");
    },
  );

  test("enum is text; set is text, said in the review", () => {
    expect(sourceColumnType(mysql("enum", "enum('a','b')"))).toEqual({ type: "text" });
    const set = mysql("set", "set('a','b')");
    const answer = sourceColumnType(set);
    expect(answer).toEqual({ type: "text", note: "as-text" });
    expect(sourceTypeLine("tags", set, answer)).toBe(
      "`tags` is set, which a table's column cannot hold: it is kept as its text.",
    );
  });

  test("json is json, taken as sent", () => {
    expect(sourceColumnType(mysql("json"))).toEqual({ type: "json" });
  });

  test("a date is a date, and a zero date is read as empty", () => {
    const column = mysql("date");
    const answer = sourceColumnType(column);
    expect(answer).toEqual({ type: "date", note: "zero-date" });
    expect(mysqlTextSql(column, "`d`")).toBe(
      "if(year(`d`) = 0 or month(`d`) = 0 or dayofmonth(`d`) = 0, null, `d`)",
    );
    expect(sourceTypeLine("d", column, answer)).toBe(
      "`d` is a MySQL date: a zero date (0000-00-00) is read as empty.",
    );
  });

  test("a datetime has no zone: its wall time is read, in UTC unless `zones:` names one", () => {
    const column = mysql("datetime", "datetime(6)");
    const answer = sourceColumnType(column);
    expect(answer).toEqual({ type: "timestamp", conversion: "zone", note: "zone" });
    expect(mysqlTextSql(column, "`at`")).toBe(
      "if(year(`at`) = 0 or month(`at`) = 0 or dayofmonth(`at`) = 0, null, date_format(`at`, '%Y-%m-%d %H:%i:%s.%f'))",
    );
    expect(sourceTypeLine("at", column, answer)).toBe(
      "`at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another. A zero date (0000-00-00) is read as empty.",
    );
    expect(sourceTypeLine("at", column, answer, "Europe/Madrid")).toMatch(
      /read as Europe\/Madrid\./,
    );
  });

  test("a timestamp is a moment MySQL keeps in UTC: read in the session's UTC, with its offset", () => {
    const column = mysql("timestamp");
    expect(sourceColumnType(column)).toEqual({ type: "timestamp", note: "zero-date" });
    expect(mysqlTextSql(column, "max(`t`)")).toBe(
      "if(year(max(`t`)) = 0 or month(max(`t`)) = 0 or dayofmonth(max(`t`)) = 0, null, concat(date_format(max(`t`), '%Y-%m-%d %H:%i:%s.%f'), '+00'))",
    );
  });

  test("a time is text (it may pass 24 hours, or be negative)", () => {
    expect(sourceColumnType(mysql("time", "time(3)"))).toEqual({ type: "text", note: "as-text" });
  });

  test.each(["binary", "varbinary", "tinyblob", "blob", "mediumblob", "longblob"])(
    "%s is left out, said in the review",
    (type) => {
      const column = mysql(type);
      const answer = sourceColumnType(column);
      expect(answer).toEqual({ type: null, note: "left-out" });
      expect(sourceTypeLine("raw", column, answer)).toBe(
        `\`raw\` is ${type}, which a table's column cannot hold: it is left out.`,
      );
    },
  );

  test("a spatial type is kept as its text, read through st_astext", () => {
    const column = mysql("point");
    expect(sourceColumnType(column)).toEqual({ type: "text", conversion: "text", note: "as-text" });
    expect(mysqlTextSql(column, "`p`")).toBe("st_astext(`p`)");
  });

  test("a Postgres column is still answered by Postgres's map", () => {
    expect(sourceColumnType({ type: "int4", typtype: "b" })).toEqual({ type: "integer" });
    expect(sourceColumnType({ type: "timestamp", typtype: "b", connector: "postgres" })).toEqual({
      type: "timestamp",
      conversion: "zone",
      note: "zone",
    });
  });
});
