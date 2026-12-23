import { describe, expect, test } from "vitest";
import {
  exactJson,
  fromRoundedHeader,
  keepRounded,
  longNumberProblem,
  readJson,
  roundedHeader,
  roundedNumbers,
} from "./json.js";

const ID = "1234567890123456789";

describe("the numbers that JSON.parse changes", () => {
  test.each([
    "0",
    "-0",
    "-0.0",
    "1.0",
    "1e2",
    "1E+2",
    "0.1",
    "10e-1",
    "1.50",
    "100000000000000000000000",
    "1234567890123456800",
    "9007199254740992",
    "0.12345678901234568",
    "5e-324",
    "1.7976931348623157e308",
    "0e999",
  ])("%s is not one", (text) => {
    expect(roundedNumbers(text)).toEqual([]);
  });

  test.each([
    ID,
    `-${ID}`,
    "9007199254740993",
    "0.1234567890123456789",
    "1e400",
    "1e-400",
    `${ID}e2`,
  ])("%s is one", (text) => {
    expect(roundedNumbers(text)).toEqual([{ path: "", number: text }]);
  });

  test("are named by where they are, and digits in text are not numbers", () => {
    const text = `{"a": [1, {"x/y~z": ${ID}}], "\\"${ID}": "${ID}", "t": "a \\" ${ID} \\\\", "b": {"c": -${ID}}, "d": [[], ${ID}]}`;
    expect(roundedNumbers(text)).toEqual([
      { path: "/a/1/x~1y~0z", number: ID },
      { path: "/b/c", number: `-${ID}` },
      { path: "/d/1", number: ID },
    ]);
    expect(roundedNumbers(text, 1)).toHaveLength(1);
    // Written again, each is what it was, whatever its layout.
    const again = exactJson(readJson(text), 2);
    expect(roundedNumbers(again)).toEqual(roundedNumbers(text));
    expect(JSON.parse(again)).toEqual(JSON.parse(text));
  });
});

test("a value with no such number is written as JSON.stringify writes it", () => {
  const value = { a: [1.5, "x", null], b: { c: true } };
  expect(exactJson(value, 2)).toBe(JSON.stringify(value, null, 2));
});

test("what the server says of its rows is kept, for a value that is the number itself too", () => {
  const rows: Record<string, unknown>[] = [
    { a: 1 },
    { extra: { id: Number(ID) }, bare: Number(ID) },
  ];
  keepRounded(rows, [
    { row: 1, column: "extra", numbers: [{ path: "/id", number: ID }] },
    { row: 1, column: "bare", numbers: [{ path: "", number: ID }] },
    { row: 7, column: "extra", numbers: [{ path: "/id", number: ID }] },
  ]);
  expect(exactJson(rows[1]?.extra)).toBe(`{"id":${ID}}`);
  expect(exactJson(rows[1]?.bare)).toBe(ID);
});

test("a header says it of one row, for any name of a column or a key", () => {
  const values = [
    { row: 0, column: "extra", numbers: [{ path: "", number: ID }] },
    {
      row: 0,
      column: "a/b, ñ=",
      numbers: [
        { path: "/x~1y/0", number: ID },
        { path: "/%", number: ID },
      ],
    },
  ];
  const header = roundedHeader(values);
  expect(header).toMatch(/^[!-~ ]+$/);
  expect(fromRoundedHeader(header)).toEqual(values);
  expect(fromRoundedHeader(null)).toEqual([]);
  const many = Array.from({ length: 1000 }, (_, at) => ({ path: `/${at}`, number: ID }));
  const cut = roundedHeader([{ row: 0, column: "extra", numbers: many }]);
  expect(cut.length).toBeLessThan(4100);
  expect(cut.endsWith(", ...")).toBe(true);
  expect(fromRoundedHeader(cut)[0]?.numbers[0]).toEqual({ path: "/0", number: ID });
});

test("a person is told which number, where, and what to do", () => {
  expect(longNumberProblem('{"a":1}')).toBeUndefined();
  expect(longNumberProblem(`{"owner":{"ids":[${ID}]}}`)).toBe(
    `The number ${ID} at owner.ids.0 has too many digits to save as a number. To save it as text, put it in quotes.`,
  );
});
