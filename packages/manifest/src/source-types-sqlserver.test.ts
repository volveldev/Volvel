import { describe, expect, test } from "vitest";
import { sourceColumnType, sourceTypeLine } from "./source-types.js";
import {
  SQLSERVER_TYPE_UNSAID,
  sqlserverColumnType,
  sqlserverTextSql,
} from "./source-types-sqlserver.js";
import { sourceProblem } from "./source-words.js";

/** SQL Server's half of the one type map (decision 0023 §7): one test for each type. */
describe("the SQL Server type map", () => {
  test.each([
    ["bit", "boolean", "cast([c] as char(1))"],
    ["tinyint", "integer", "cast([c] as varchar(20))"],
    ["smallint", "integer", "cast([c] as varchar(20))"],
    ["int", "integer", "cast([c] as varchar(20))"],
    ["bigint", "integer", "cast([c] as varchar(20))"],
    ["float", "number", "convert(varchar(30), [c], 3)"],
    ["real", "number", "convert(varchar(30), [c], 3)"],
    ["char", "text", "[c]"],
    ["varchar", "text", "[c]"],
    ["nchar", "text", "[c]"],
    ["nvarchar", "text", "[c]"],
    ["text", "text", "[c]"],
    ["ntext", "text", "[c]"],
    ["date", "date", "convert(varchar(10), [c], 23)"],
    ["uniqueidentifier", "uuid", "lower(cast([c] as char(36)))"],
    ["timestamp", "integer", "cast(cast([c] as bigint) as varchar(20))"],
    ["rowversion", "integer", "cast(cast([c] as bigint) as varchar(20))"],
  ])("%s is taken as %s, read as its text", (type, column, read) => {
    expect(sqlserverColumnType({ type })).toEqual({ type: column });
    expect(sqlserverTextSql("c", { type })).toBe(read);
  });

  test("nvarchar(max) is text, as any length is", () => {
    expect(sqlserverColumnType({ type: "nvarchar", maxLength: -1 })).toEqual({ type: "text" });
  });

  test("decimal and numeric are numbers, with the review's line about their digits", () => {
    for (const type of ["decimal", "numeric"]) {
      const answer = sqlserverColumnType({ type, precision: 38, scale: 10 });
      expect(answer).toEqual({ type: "number", note: "numeric" });
      expect(sqlserverTextSql("c", { type })).toBe("cast([c] as varchar(50))");
      expect(sourceTypeLine("fee", { type }, answer)).toMatch(/15 significant digits/);
    }
  });

  test("money keeps its four decimals: a plain cast would keep two", () => {
    for (const type of ["money", "smallmoney"]) {
      expect(sqlserverColumnType({ type })).toEqual({ type: "number", conversion: "numeric" });
      expect(sqlserverTextSql("c", { type })).toBe("convert(varchar(30), [c], 2)");
    }
  });

  test("datetime2, datetime and smalldatetime are times without a zone, read in one", () => {
    for (const type of ["datetime2", "datetime", "smalldatetime"]) {
      expect(sqlserverColumnType({ type })).toEqual({
        type: "timestamp",
        conversion: "zone",
        note: "zone",
      });
      // Their wall time, cut to the microsecond: never rounded into the next second, or year.
      expect(sqlserverTextSql("c", { type })).toMatch(
        /^convert\(varchar\(27\), dateadd\(nanosecond/,
      );
    }
    const answer = sqlserverColumnType({ type: "datetime2", scale: 7 });
    expect(sourceTypeLine("at", { type: "datetime2", scale: 7 }, answer)).toBe(
      "`at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another. It is kept to the microsecond.",
    );
  });

  test("datetimeoffset is a moment: read in UTC, its offset not kept", () => {
    expect(sqlserverColumnType({ type: "datetimeoffset" })).toEqual({ type: "timestamp" });
    expect(sqlserverTextSql("c", { type: "datetimeoffset" })).toBe(
      "convert(varchar(34), dateadd(nanosecond, -(datepart(nanosecond, [c]) % 1000), [c]), 127)",
    );
  });

  test.each([
    ["time", "cast(dateadd(nanosecond, -(datepart(nanosecond, [c]) % 1000), [c]) as varchar(16))"],
    ["xml", "cast([c] as nvarchar(max))"],
    ["sql_variant", "cast([c] as nvarchar(4000))"],
    ["hierarchyid", "[c].ToString()"],
    ["geography", "[c].ToString()"],
    ["geometry", "[c].ToString()"],
  ])("%s is kept as its text, with a line", (type, read) => {
    const answer = sqlserverColumnType({ type });
    expect(answer).toEqual({ type: "text", conversion: "text", note: "as-text" });
    expect(sqlserverTextSql("c", { type })).toBe(read);
    expect(sourceTypeLine("c", { type }, answer)).toBe(
      `\`c\` is ${type}, which a table's column cannot hold: it is kept as its text.`,
    );
  });

  test.each(["binary", "varbinary", "image"])("%s is left out, with a line", (type) => {
    const answer = sqlserverColumnType({ type });
    expect(answer).toEqual({ type: null, note: "left-out" });
    expect(sourceTypeLine("c", { type }, answer)).toBe(
      `\`c\` is ${type}, which a table's column cannot hold: it is left out.`,
    );
  });

  test("a type made in .NET, which the catalog does not name, is left out and said so (#1303)", () => {
    const column = { type: SQLSERVER_TYPE_UNSAID };
    const answer = sqlserverColumnType(column);
    expect(answer).toEqual({ type: null, note: "left-out" });
    expect(sourceTypeLine("shape", column, answer)).toBe(
      "`shape` is user-defined type, which a table's column cannot hold: it is left out.",
    );
    // Its value is not read: the login may have no right to run the type's code.
    expect(sqlserverTextSql("shape", column)).toBe("N'(user-defined type)'");
  });

  test("the one map answers by the source's connector", () => {
    // `timestamp` is a time to Postgres and a rowversion to SQL Server.
    expect(sourceColumnType({ type: "timestamp" })).toMatchObject({ type: "timestamp" });
    expect(sourceColumnType({ type: "timestamp" }, "sqlserver")).toEqual({ type: "integer" });
    expect(sourceColumnType({ type: "bit" }, "sqlserver")).toEqual({ type: "boolean" });
  });

  test("a name is quoted, its ] doubled", () => {
    expect(sqlserverTextSql("a]b", { type: "nvarchar" })).toBe("[a]]b]");
  });
});

describe("SQL Server's refusals in words (POLISH-009)", () => {
  const said = (error: object) => sourceProblem("lab/results", error)?.message;

  test("a refused login, and a database it may not open", () => {
    expect(said({ code: "ELOGIN", number: 18456, message: "Login failed for user 'x'." })).toBe(
      'The data source "lab/results" refused the SQL login or its password.',
    );
    expect(said({ code: "ELOGIN", number: 4060, message: "Login failed for user 'x'." })).toBe(
      'The data source "lab/results" has no database by that name, or its SQL login may not open it.',
    );
  });

  test("a certificate that could not be checked", () => {
    expect(
      said({
        code: "ESOCKET",
        message: "Failed to connect to h:1433 - self-signed certificate",
        cause: { code: "DEPTH_ZERO_SELF_SIGNED_CERT" },
      }),
    ).toMatch(/certificate that could not be checked/);
  });

  test("an address that does not answer, and a statement too slow", () => {
    const refused = sourceProblem(
      "lab/results",
      {
        code: "ESOCKET",
        message: "Failed to connect",
        cause: { errors: [{ code: "ECONNREFUSED" }] },
      },
      { host: "db", port: 1433 },
    );
    expect(refused?.code).toBe("source_unreachable");
    expect(refused?.message).toMatch(/at db, port 1433/);
    expect(
      sourceProblem("lab/results", {
        code: "ETIMEOUT",
        message: "Timeout: Request failed to complete in 15000ms",
      })?.code,
    ).toBe("source_slow");
  });

  test("a statement its user may not run", () => {
    expect(
      said({ code: "EREQUEST", number: 229, message: "The SELECT permission was denied" }),
    ).toBe('The data source "lab/results" does not let its user do that.');
  });
});
