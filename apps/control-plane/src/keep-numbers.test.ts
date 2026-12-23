import { readJson, readJsonValue } from "@volvel/widgets/internal/json";
import { describe, expect, test } from "vitest";
import { keepNumbers } from "./kernel/data/keep-numbers.js";

/** Two IDs that a double cannot tell apart: a script reads both as the same number. */
const A = "1234567890123456789";
const B = "1234567890123456788";
const READ = String(Number(A));

/** What is stored when a script reads `stored`, changes it and writes it back. */
// biome-ignore lint/suspicious/noExplicitAny: a script's value has any shape.
function written(stored: string, change: (value: any) => unknown) {
  const text = JSON.stringify(change(JSON.parse(stored)));
  return keepNumbers(text, readJson(stored));
}

describe("a stored number is put back where only it can be meant", () => {
  test.each([
    ["another key changed", `{"id":${A},"a":1}`, (v) => ({ ...v, a: 2 }), `{"id":${A},"a":2}`],
    [
      "keys in another order",
      `{"id":${A},"a":1}`,
      (v) => ({ a: v.a, id: v.id }),
      `{"a":1,"id":${A}}`,
    ],
    ["the key has another name", `{"id":${A}}`, (v) => ({ was: v.id }), `{"was":${A}}`],
    ["an item in front", `[{"id":${A}}]`, (v) => [{ id: 1 }, ...v], `[{"id":1},{"id":${A}}]`],
    ["its item changed", `[{"id":${A},"n":1}]`, ([v]) => [{ ...v, n: 2 }], `[{"id":${A},"n":2}]`],
    [
      "one number at two places",
      `{"a":${A},"b":[${A}]}`,
      (v) => ({ ...v, c: 1 }),
      `{"a":${A},"b":[${A}],"c":1}`,
    ],
    [
      "two that read the same, by their keys",
      `{"a":${A},"b":${B}}`,
      (v) => ({ ...v, c: 1 }),
      `{"a":${A},"b":${B},"c":1}`,
    ],
    [
      "two that read the same, in a list as it was",
      `{"l":[${A},${B}]}`,
      (v) => ({ ...v, c: 1 }),
      `{"l":[${A},${B}],"c":1}`,
    ],
    [
      "two that read the same, in one object where another key changed",
      `{"who":{"id":${A},"of":${B},"n":1}}`,
      (v) => ({ who: { ...v.who, n: 2 } }),
      `{"who":{"id":${A},"of":${B},"n":2}}`,
    ],
    [
      "two that read the same, in objects as they were",
      `{"p":{"n":"x","id":${A}},"q":{"n":"y","id":${B}},"r":{"s":1}}`,
      (v) => ({ ...v, r: { s: 2 } }),
      `{"p":{"n":"x","id":${A}},"q":{"n":"y","id":${B}},"r":{"s":2}}`,
    ],
    [
      "a number with many decimals",
      '{"a":0.12345678901234567891}',
      (v) => ({ ...v, c: 1 }),
      '{"a":0.12345678901234567891,"c":1}',
    ],
    // biome-ignore lint/suspicious/noExplicitAny: a script's value has any shape.
  ] as [string, string, (value: any) => unknown, string][])("%s", (_, stored, change, text) => {
    const { kept, ...rest } = written(stored, change);
    expect(rest).toEqual({ text, rounded: [] });
    expect(kept.length).toBeGreaterThan(0);
  });

  // A decision: which of the two was meant cannot be seen, and a lost ID is worse than this.
  test("also when the rounded number itself was meant; after the value was empty, it is stored", () => {
    expect(written(`{"id":${A}}`, () => ({ id: Number(READ) })).text).toBe(`{"id":${A}}`);
    expect(keepNumbers(`{"id":${READ}}`, null).text).toBe(`{"id":${READ}}`);
  });

  test("the value is the number itself", () => {
    expect(keepNumbers(READ, readJsonValue(A))).toEqual({
      text: A,
      kept: [{ path: "", number: A }],
      rounded: [],
    });
  });
});

describe("where another could be meant, the number stays rounded and is told of", () => {
  const two = `[{"n":"x","id":${A}},{"n":"y","id":${B}}]`;
  const named = `{"p":{"n":"x","id":${A}},"q":{"n":"y","id":${B}}}`;
  const inner = `{"p":{"n":"x","of":{"id":${A}}},"q":{"n":"y","of":{"id":${B}}}}`;
  const lists = `{"p":{"n":"x","l":[${A}]},"q":{"n":"y","l":[${B}]}}`;
  test.each([
    ["two that read the same changed places", two, (v) => [v[1], v[0]], ["/0/id", "/1/id"]],
    ["an item in front of two", two, (v) => [{}, ...v], ["/1/id", "/2/id"]],
    ["an item of two changed", two, (v) => [{ ...v[0], n: "z" }, v[1]], ["/0/id", "/1/id"]],
    ["two objects changed places", named, (v) => ({ p: v.q, q: v.p }), ["/p/id", "/q/id"]],
    ["an object took another's place", named, (v) => ({ p: v.q }), ["/p/id"]],
    ["a number took another's place", `{"a":${A},"b":${B}}`, (v) => ({ a: v.b }), ["/a"]],
    [
      "what is around two objects changed places",
      inner,
      (v) => ({ p: v.q, q: v.p }),
      ["/p/of/id", "/q/of/id"],
    ],
    [
      "what is around two lists changed places",
      lists,
      (v) => ({ p: v.q, q: v.p }),
      ["/p/l/0", "/q/l/0"],
    ],
    // The one added can be another row's.
    ["one more than there was", `[${A}]`, (v) => [v[0], v[0]], ["/0", "/1"]],
    ["nothing is stored that reads so", '{"a":1}', () => ({ id: Number(A) }), ["/id"]],
    // biome-ignore lint/suspicious/noExplicitAny: a script's value has any shape.
  ] as [string, string, (value: any) => unknown, string[]][])("%s", (_, stored, change, paths) => {
    const { text, rounded } = written(stored, change);
    expect(text).not.toMatch(new RegExp(`${A}|${B}`));
    expect(rounded).toEqual(paths.map((path) => ({ path, number: READ })));
  });

  test("a new row has nothing stored", () => {
    expect(keepNumbers(`{"id":${READ}}`, undefined).rounded).toHaveLength(1);
    expect(keepNumbers('{"id":5,"at":0.1}', undefined)).toEqual({
      text: '{"id":5,"at":0.1}',
      kept: [],
      rounded: [],
    });
  });
});

test("text copied from a row is right as it is", () => {
  expect(keepNumbers(`{"id":${A}}`, readJson(`{"id":${B}}`))).toEqual({
    text: `{"id":${A}}`,
    kept: [],
    rounded: [],
  });
});

test("the check of numbers has limits", () => {
  const items = Array.from({ length: 20_000 }, (_, n) => `{"n":${n},"id":${n % 2 ? A : B}}`);
  const stored = readJson(`{"l":[${items.join()}]}`);
  const next = JSON.stringify({ l: [{}, ...(JSON.parse(`[${items.join()}]`) as unknown[])] });
  const deep = `${"[".repeat(3000)}${`${READ},`.repeat(20_000)}1${"]".repeat(3000)}`;
  const inside = `${'{"a":'.repeat(3000)}[${`${READ},`.repeat(20_000)}1]${"}".repeat(3000)}`;
  const start = performance.now();
  expect(keepNumbers(inside, readJson(`{"a":${A},"b":${B}}`)).kept).toEqual([]);
  expect(keepNumbers(next, stored).rounded).toHaveLength(100);
  expect(JSON.stringify(keepNumbers(deep, stored).rounded).length).toBeLessThan(10_000);
  expect(performance.now() - start).toBeLessThan(2000);
});
