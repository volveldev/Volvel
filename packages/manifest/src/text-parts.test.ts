import { expect, test } from "vitest";
import { splitAs, withoutRange } from "./text-parts.js";

test("the range at the end of a type checker's message is taken off", () => {
  for (const [message, kept] of [
    ["order.total is a number, not a text (at 12-18)", "order.total is a number, not a text"],
    ["order.total is a number (at 12-18)  ", "order.total is a number (at 12-18)  "],
    ["order.total is a number(at 1-2)", "order.total is a number"],
    ["order.total is a number \t (at 1-2)", "order.total is a number"],
    ["a (at 1-2) b (at 3-4)", "a (at 1-2) b"],
    ["a (at 1-2) b", "a (at 1-2) b"],
    ["a (at x-2)", "a (at x-2)"],
    ["a (at 1-)", "a (at 1-)"],
    ["a (at -2)", "a (at -2)"],
    ["a (at 1-2))", "a (at 1-2))"],
    ["(at 1-2)", ""],
    ["a (at 1-2 )", "a (at 1-2 )"],
    ["", ""],
  ] as const) {
    expect(withoutRange(message), message).toBe(kept);
  }
});

test("a long message is read in under 500 ms", () => {
  const message = `x${" ".repeat(200_000)}y`;
  const start = performance.now();
  const read = withoutRange(message);
  expect(performance.now() - start).toBeLessThan(500);
  expect(read).toBe(message);
});

test("an export list is split at each `as` with white space on both sides", () => {
  for (const [part, parts] of [
    ["a", ["a"]],
    ["a as b", ["a", "b"]],
    ["a  as\tb", ["a", "b"]],
    ["a as b as c", ["a", "b", "c"]],
    ["alias as b", ["alias", "b"]],
    ["a asb", ["a asb"]],
    ["as", ["as"]],
    [" as b", ["", "b"]],
    ["a as ", ["a", ""]],
    ["a as as b", ["a", "as b"]],
    ["has as was", ["has", "was"]],
    ["a\nas\nb", ["a", "b"]],
  ] as const) {
    expect(splitAs(part), part).toEqual(parts);
  }
});

test("a long export list is split in under 500 ms", () => {
  const part = `a${" ".repeat(200_000)}b`;
  const start = performance.now();
  const parts = splitAs(part);
  expect(performance.now() - start).toBeLessThan(500);
  expect(parts).toEqual([part]);
});
