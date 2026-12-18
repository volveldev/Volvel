import { describe, expect, test } from "vitest";
import { lastLineHas } from "./last-line.js";

const timed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

/** A phrase, an ending and the fewest characters between them, as the callers ask. */
const SHAPES: [string, string, number][] = [
  [": has no ", " beside it.", 0],
  ["whose ", ". Nothing was written.", 1],
  [": '", "'", 0],
];

/** Each text, and whether its last line has each shape above, in order. */
const TEXTS: [string, boolean, boolean, boolean][] = [
  ["", false, false, false],
  ["'", false, false, false],
  [": '", false, false, false],
  [": ''", false, false, true],
  [": 'x'", false, false, true],
  ["Unexpected character: 'b'", false, false, true],
  ["Unexpected character: 'b' here", false, false, false],
  ["a: 'b\nc'", false, false, false],
  ["a\n: 'c'", false, false, true],
  ["a: 'b\rc'", false, false, false],
  ["a: 'b\u2028c'", false, false, false],
  ["x: 'y: 'z'", false, false, true],
  ["scripts/a.ts: has no a.yaml beside it.", true, false, false],
  ["scripts/a.ts: has no  beside it.", true, false, false],
  ["scripts/a.ts: has no beside it.", false, false, false],
  ["first\nscripts/a.ts: has no a.yaml beside it.", true, false, false],
  ["scripts/a.ts: has no a\nyaml beside it.", false, false, false],
  ["The value of row 3 whose id is 7 is too long. Nothing was written.", false, true, false],
  ["whose . Nothing was written.", false, false, false],
  ["whose x. Nothing was written.", false, true, false],
  ["whose. Nothing was written.", false, false, false],
  ["whose x\ny. Nothing was written.", false, false, false],
  ["x\nwhose y. Nothing was written.", false, true, false],
  ["whose y. Nothing was written. ", false, false, false],
  ["Nothing was written.", false, false, false],
];

describe("the last line of a text, read for a phrase and an ending", () => {
  test("it finds the phrase and the ending on the last line only", () => {
    for (const [text, ...has] of TEXTS) {
      SHAPES.forEach(([head, tail, between], index) => {
        expect(lastLineHas(text, head, tail, between), `${head}|${text}`).toBe(has[index]);
      });
    }
  });

  test("a text of 200 KB is read in under 500 ms", () => {
    for (const [head, tail, between] of SHAPES) {
      const text = head.repeat(Math.ceil(200_000 / head.length));
      const open = `${text}x`;
      const closed = `${text}x${tail}`;
      expect(timed(() => lastLineHas(open, head, tail, between))).toBeLessThan(500);
      expect(timed(() => lastLineHas(closed, head, tail, between))).toBeLessThan(500);
      expect(lastLineHas(closed, head, tail, between)).toBe(true);
    }
  });
});
