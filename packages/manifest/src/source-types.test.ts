import { describe, expect, test } from "vitest";
import { conversionSql, sourceColumnType, sourceTypeLine } from "./source-types.js";

/** The one type map (decision 0018 §6): one answer for each type, wherever it is read. */
describe("the one type map", () => {
  test.each([
    ["int2", "integer"],
    ["int4", "integer"],
    ["int8", "integer"],
    ["float4", "number"],
    ["float8", "number"],
    ["text", "text"],
    ["varchar", "text"],
    ["bpchar", "text"],
    ["name", "text"],
    ["bool", "boolean"],
    ["timestamptz", "timestamp"],
    ["date", "date"],
    ["json", "json"],
    ["jsonb", "json"],
    ["uuid", "uuid"],
  ])("%s is taken as %s, with no conversion", (type, column) => {
    expect(sourceColumnType({ type, typtype: "b" })).toEqual({ type: column });
  });

  test("numeric is a number, with the review's line about its digits (owner, 0.10)", () => {
    const answer = sourceColumnType({ type: "numeric", typtype: "b", category: "N" });
    expect(answer).toEqual({ type: "number", note: "numeric" });
    expect(sourceTypeLine("fee", { type: "numeric" }, answer)).toMatch(/15 significant digits/);
  });

  test("money is a number, converted through numeric", () => {
    expect(sourceColumnType({ type: "money", typtype: "b" })).toEqual({
      type: "number",
      conversion: "numeric",
    });
  });

  test("a timestamp without a time zone is read in a zone: UTC unless one is named", () => {
    const answer = sourceColumnType({ type: "timestamp", typtype: "b", category: "D" });
    expect(answer).toEqual({ type: "timestamp", conversion: "zone", note: "zone" });
    expect(conversionSql("seen_at", "zone")).toBe("seen_at at time zone 'UTC'");
    expect(conversionSql("seen_at", "zone", "America/Los_Angeles")).toBe(
      "seen_at at time zone 'America/Los_Angeles'",
    );
    expect(sourceTypeLine("seen_at", { type: "timestamp" }, answer)).toMatch(/read as UTC/);
    expect(
      sourceTypeLine("seen_at", { type: "timestamp" }, answer, "America/Los_Angeles"),
    ).toMatch(/read as America\/Los_Angeles\.$/);
  });

  test("citext is text, converted, and its comparisons are no longer blind to case", () => {
    const answer = sourceColumnType({ type: "citext", typtype: "b", category: "S" });
    expect(answer).toEqual({ type: "text", conversion: "text", note: "case" });
    expect(sourceTypeLine("email", { type: "citext" }, answer)).toMatch(/blind to case/);
  });

  test("an enum is text, converted", () => {
    expect(sourceColumnType({ type: "order_state", typtype: "e", category: "E" })).toEqual({
      type: "text",
      conversion: "text",
    });
  });

  test("a domain is its base type's, and its check is not kept", () => {
    const answer = sourceColumnType({
      type: "int4",
      typtype: "b",
      category: "N",
      domain: "positive_int",
    });
    expect(answer).toEqual({ type: "integer", note: "domain" });
    expect(
      sourceTypeLine("tries", { type: "int4", domain: "positive_int" }, answer),
    ).toMatch(/domain positive_int, kept as integer/);
    // A domain over a type that is converted is converted as that type is.
    expect(sourceColumnType({ type: "citext", typtype: "b", domain: "email" })).toMatchObject({
      type: "text",
      conversion: "text",
    });
  });

  test("an array is json, through to_jsonb", () => {
    expect(sourceColumnType({ type: "_text", typtype: "b", category: "A" })).toEqual({
      type: "json",
      conversion: "json",
    });
    expect(conversionSql("tags", "json")).toBe("to_jsonb(tags)");
  });

  test.each([
    "interval",
    "time",
    "timetz",
    "inet",
    "cidr",
    "macaddr",
    "xml",
    "bit",
    "int4range",
  ])("%s is kept as its text, with the review's line", (type) => {
    const answer = sourceColumnType({ type, typtype: type.endsWith("range") ? "r" : "b" });
    expect(answer).toEqual({ type: "text", conversion: "text", note: "as-text" });
    expect(sourceTypeLine("x", { type }, answer)).toMatch(/kept as its text/);
  });

  test("bytea has no column: it is left out", () => {
    const answer = sourceColumnType({ type: "bytea", typtype: "b", category: "U" });
    expect(answer).toEqual({ type: null, note: "left-out" });
    expect(sourceTypeLine("photo", { type: "bytea" }, answer)).toMatch(/left out/);
  });
});
