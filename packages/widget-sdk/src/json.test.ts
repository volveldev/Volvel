import { describe, expect, test } from "vitest";
import {
  exactJson,
  findRounded,
  foundIn,
  fromRoundedHeader,
  keepRounded,
  longNumberProblem,
  newWork,
  type RoundedValue,
  readJson,
  roundedHeader,
  typedNumberProblem,
  withNumbersAsText,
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
    // A double written with 17 digits, as some programs write one.
    "0.10000000000000001",
    "1.1000000000000001",
    `0.${"1".padEnd(40_000, "0")}`,
  ])("%s is not one", (text) => {
    expect(findRounded(text).numbers).toEqual([]);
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
    expect(findRounded(text).numbers).toEqual([{ path: "", number: text }]);
  });

  test("are named by where they are, and digits in text are not numbers", () => {
    const text = `{"a": [1, {"x/y~z": ${ID}}], "\\"${ID}": "${ID}", "t": "a \\" ${ID} \\\\", "b": {"c": -${ID}}, "d": [[], ${ID}]}`;
    expect(findRounded(text).numbers).toEqual([
      { path: "/a/1/x~1y~0z", number: ID },
      { path: "/b/c", number: `-${ID}` },
      { path: "/d/1", number: ID },
    ]);
    expect(findRounded(text, { most: 1 })).toMatchObject({
      numbers: [{ path: "/a/1/x~1y~0z" }],
      more: true,
    });
    // Written again, each is what it was, whatever its layout.
    const again = exactJson(readJson(text), 2);
    expect(findRounded(again).numbers).toEqual(findRounded(text).numbers);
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

test("a value whose numbers are not all named says that some can be rounded", () => {
  const rows = [{ extra: { a: Number(ID), b: Number(ID) }, bare: 5 }];
  keepRounded(rows, [
    { row: 0, column: "extra", numbers: [{ path: "/a", number: ID }], more: true },
    { row: 0, column: "bare", numbers: [], more: true },
  ]);
  const said = "Numbers here can be rounded: ";
  expect(exactJson(rows[0]?.extra)).toBe(`${said}{"a":${ID},"b":${Number(ID)}}`);
  expect(exactJson(rows[0]?.extra, 2)).toMatch(new RegExp(`^${said}{\\n`));
  expect(exactJson(rows[0]?.bare)).toBe(`${said}5`);
  // Where the value was read, its own text is there, with each number.
  const many = `[${Array(1500).fill(ID).join()}]`;
  expect(exactJson(readJson(many))).toBe(many);
});

test("a key that comes twice has its last value", () => {
  const found = (text: string) => findRounded(text).numbers;
  expect(found(`{"id":${ID},"id":5}`)).toEqual([]);
  expect(found(`{"id":5,"id":${ID}}`)).toEqual([{ path: "/id", number: ID }]);
  expect(found(`{"id":1234567890123456788,"id":${ID}}`)).toEqual([{ path: "/id", number: ID }]);
  expect(found(`{"o":{"id":${ID}},"id":${ID},"o":{"x":1}}`)).toEqual([{ path: "/id", number: ID }]);
  expect(found(`[{"id":${ID}},{"id":5}]`)).toEqual([{ path: "/0/id", number: ID }]);
});

test("text that looks like what holds a number's place stays text", () => {
  const text = `{"id":${ID},"a":"\\u00010\\u0001","b":"0","c":":0"}`;
  const [row] = [{ extra: JSON.parse(text) as unknown }];
  keepRounded(
    [row as Record<string, unknown>],
    [{ row: 0, column: "extra", numbers: [{ path: "/id", number: ID }] }],
  );
  expect(exactJson(row?.extra)).toBe(text);
});

test("the true numbers can stand in a value as text", () => {
  expect(withNumbersAsText(readJson(`{"a":[${ID},1]}`), newWork())).toEqual({
    value: { a: [ID, 1] },
  });
  // With more of them than are named, the others would be wrong without a word.
  const many = readJson(`[${Array(1500).fill(ID).join()}]`);
  expect(withNumbersAsText(many, newWork())).toBeUndefined();
});

test("JSON as it was read is written as it was, less its space", () => {
  expect(exactJson(readJson(`{ "a b" : [ ${ID} ,\n 1.0 ] , "t" : " \\" , " }`))).toBe(
    `{"a b":[${ID},1.0],"t":" \\" , "}`,
  );
});

describe("the check of numbers has limits", () => {
  const timed = <T>(run: () => T): T => {
    const start = performance.now();
    const out = run();
    expect(performance.now() - start).toBeLessThan(1000);
    return out;
  };
  const size = (value: unknown) => JSON.stringify(value).length;

  test("of digits", () => {
    const zeros = `1.${"0".repeat(500_000)}1`;
    expect(timed(() => findRounded(`{"a":${zeros}}`))).toEqual({
      numbers: [],
      more: true,
      at: "/a",
    });
    const digits = "9".repeat(1_000_000);
    expect(timed(() => findRounded(`[${digits}]`))).toEqual({ numbers: [], more: true, at: "/0" });
    expect(size(longNumberProblem(`{"a":${"9".repeat(900)}}`))).toBeLessThan(200);
  });

  test("of numbers", () => {
    const text = `[${Array.from({ length: 50_000 }, () => ID).join()}]`;
    const found = timed(() => findRounded(text));
    expect(found.numbers).toHaveLength(1000);
    expect(found.more).toBe(true);
  });

  test("of places", () => {
    const deep = timed(() =>
      findRounded(`${"[".repeat(200_000)}${`${ID},`.repeat(20_000)}1${"]".repeat(200_000)}`),
    );
    expect(deep).toMatchObject({ numbers: [], more: true });
    expect(size(deep)).toBeLessThan(2000);
    const key = "k".repeat(500_000);
    const under = timed(() => findRounded(`{"${key}":[${Array(20_000).fill(ID).join()}]}`));
    expect(under).toEqual({ numbers: [], more: true, at: "" });
    // One that is not wanted costs no path either.
    const wanted = timed(() =>
      findRounded(`{"${key}":[${Array(20_000).fill(ID).join()}]}`, {
        wanted: (place) => place.key(0) === "a",
      }),
    );
    expect(wanted).toEqual({ numbers: [] });
  });

  /** How many numbers were looked at, which is work that no answer shows. */
  const looked = (text: string) => {
    let count = 0;
    const wanted = () => {
      count++;
      return true;
    };
    const work = newWork();
    const found = findRounded(text, { most: 100, wanted, work });
    return { count, found, spent: newWork().left - work.left };
  };

  test("for one name again and again", () => {
    const same = `{${Array(40_000).fill(`"a":${ID}`).join()}}`;
    for (const text of [
      same,
      `${"[".repeat(490)}${same}${"]".repeat(490)}`,
      `${'{"a":'.repeat(240)}${same}${"}".repeat(240)}`,
    ]) {
      const { count, found, spent } = looked(text);
      expect(count).toBe(101);
      expect(found.more).toBe(true);
      expect(found.numbers.length).toBeLessThanOrEqual(1);
      // 101 numbers, each with a path of up to 1,000 characters.
      expect(spent).toBeLessThan(110_000);
    }
    // What is around the numbers is work too, though none of it is in the answer.
    const deep = `{${Array(2000)
      .fill(`"a":${"[".repeat(490)}${ID}${"]".repeat(490)}`)
      .join()}}`;
    const work = newWork();
    expect(findRounded(deep, { work })).toMatchObject({ more: true });
    expect(newWork().left - work.left).toBeLessThan(1_010_000);
  });

  test("for many values that are each within them", () => {
    const text = `{"${"~".repeat(495)}":[${Array(999).fill(ID).join()}]}`;
    const work = newWork();
    const all = Array.from({ length: 1000 }, () => foundIn(readJson(text), work));
    expect(all.every((one) => one.more || one.numbers.length === 999)).toBe(true);
    const named = all.flatMap((one) => one.numbers);
    const written = named.reduce((sum, one) => sum + one.path.length + one.number.length, 0);
    expect(written).toBeLessThan(1_000_000);
    expect(newWork().left - work.left).toBeLessThan(1_010_000);
    // With none left, a value is still told from one that has no such number.
    expect(foundIn(readJson('{"phone":"1234567890123456789"}'), work)).toEqual({ numbers: [] });
  });

  test("and a value past them is not one to change", () => {
    const value = readJson(`[${Array(1001).fill(ID).join()}]`);
    expect(foundIn(value).more).toBe(true);
    expect(longNumberProblem("[1]", value)).toMatch(/cannot be changed here/);
  });
});

test("a header says it of one row, for any name of a column or a key", () => {
  const values: RoundedValue[] = [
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
  expect(fromRoundedHeader(header, {})).toEqual(values);
  expect(fromRoundedHeader(null, {})).toEqual([]);
  const numbers = Array.from({ length: 1000 }, (_, at) => ({ path: `/${at}`, number: ID }));
  // Each column that is cut says so, and so does one that comes after the header is full.
  const cut = roundedHeader(["one", "two"].map((column) => ({ row: 0, column, numbers })));
  expect(cut.length).toBeLessThan(4100);
  const read = fromRoundedHeader(cut, {});
  expect(read.map(({ column, more }) => [column, more])).toEqual([
    ["one", true],
    ["two", true],
  ]);
  expect(read[0]?.numbers[0]).toEqual({ path: "/0", number: ID });
  // Half a character cannot be written in a header, so its column says that there are others.
  const half = [{ path: "/\ud800", number: ID }];
  expect(roundedHeader([{ row: 0, column: "a", numbers: half }])).toBe("/a=...");
  // With more columns than it can name, each JSON value may have one.
  const wide = roundedHeader(
    Array.from({ length: 200 }, (_, at) => ({ row: 0, column: `${"c".repeat(50)}${at}`, numbers })),
  );
  expect(wide).toBe("...");
  expect(fromRoundedHeader(wide, { a: {}, b: 1 })).toEqual([
    { row: 0, column: "a", numbers: [], more: true },
  ]);
});

test("a person is told which number, where, and what to do", () => {
  expect(longNumberProblem('{"a":1}')).toBeUndefined();
  expect(longNumberProblem(`{"owner":{"ids":[${ID}]}}`)).toBe(
    `The number ${ID} at owner.ids.0 has too many digits to save as a number. To save it as text, put it in quotes.`,
  );
  expect(longNumberProblem('{"a":1e400}')).toBe(
    "The number 1e400 at a is larger than a number in JSON can be here. To save it as text, put it in quotes.",
  );
  expect(longNumberProblem('{"a":1e-400}')).toMatch(/is closer to 0 than/);
});

test("a typed number that would be saved as another one is refused, with the reason", () => {
  const long = "This number has too many digits to save as you typed it.";
  for (const text of ["12345678901234567890.5", "9007199254740993", "-0.12345678901234567891"]) {
    expect(typedNumberProblem(text), text).toBe(long);
  }
  expect(typedNumberProblem("1e400")).toBe("This number is too large to save.");
  expect(typedNumberProblem("1e-400")).toBe("This number is too close to 0 to save.");
  for (const text of ["", " 12.50 ", "+7", "007", "1.", ".5", "0.1", "9007199254740992", "1e3"]) {
    expect(typedNumberProblem(text), text).toBeUndefined();
  }
  // As many programs write a number: the same one, not another.
  expect(typedNumberProblem("0.10000000000000001")).toBeUndefined();
  expect(typedNumberProblem("100000000000000000000")).toBeUndefined();
});
