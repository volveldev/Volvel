import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { BASELINE, compare, measure } from "./duplication.mjs";

const clone = (a, aStart, b, bStart, lines = 10) => ({
  lines,
  first: { path: a, start: aStart, end: aStart + lines - 1 },
  second: { path: b, start: bStart, end: bStart + lines - 1 },
});

const today = [clone("a.ts", 1, "b.ts", 20), clone("c.ts", 5, "c.ts", 50, 6)];
const baseline = measure(today, 16);

describe("measure", () => {
  test("counts the clones and the lines of each pair of files, whichever file jscpd names first", () => {
    expect(measure([...today, clone("b.ts", 40, "a.ts", 60, 5)], 21)).toEqual({
      clones: 3,
      lines: 21,
      pairs: { "a.ts b.ts": 15, "c.ts c.ts": 6 },
    });
  });
});

describe("compare", () => {
  test("passes what the baseline holds, wherever its clones moved", () => {
    const moved = [clone("b.ts", 3, "a.ts", 90), clone("c.ts", 7, "c.ts", 52, 6)];
    expect(compare(moved, 16, baseline)).toEqual([]);
  });

  test("fails a new clone, naming both places and what to do instead", () => {
    const problems = compare([...today, clone("d.ts", 3, "e.ts", 40, 40)], 56, baseline);
    expect(problems[0]).toBe(
      "More duplicated code: 3 clones and 56 duplicated lines, where scripts/duplication.json says 2 and 16.",
    );
    expect(problems).toContain("  d.ts:3-42 and e.ts:40-79 (40 lines)");
    expect(problems.join("\n")).not.toMatch(/a\.ts:1/);
    expect(problems.at(-1)).toMatch(/Reuse the code that was there first/);
    expect(problems.at(-1)).toMatch(/node scripts\/duplication\.mjs record/);
  });

  test("names a new clone of a pair the baseline already holds", () => {
    const problems = compare([...today, clone("b.ts", 60, "a.ts", 80, 7)], 23, baseline);
    expect(problems).toContain("  a.ts:1-10 and b.ts:20-29 (10 lines)");
    expect(problems).toContain("  b.ts:60-66 and a.ts:80-86 (7 lines)");
  });

  test("fails a clone that grew longer", () => {
    const longer = [clone("a.ts", 1, "b.ts", 20, 14), today[1]];
    const problems = compare(longer, 20, baseline);
    expect(problems[0]).toMatch(/^More duplicated code: 2 clones and 20 duplicated lines/);
    expect(problems).toContain("  a.ts:1-14 and b.ts:20-33 (14 lines)");
  });

  test("fails more lines with fewer clones", () => {
    const problems = compare([clone("a.ts", 1, "b.ts", 20, 30)], 30, baseline);
    expect(problems[0]).toMatch(/^More duplicated code/);
  });

  test("fails a removed clone until the baseline comes down", () => {
    expect(compare([today[0]], 10, baseline)).toEqual([
      "Less duplicated code: 1 clones and 10 duplicated lines, where scripts/duplication.json says 2 and 16. Bring the baseline down: run `node scripts/duplication.mjs record` and commit scripts/duplication.json.",
    ]);
  });
});

test("the baseline holds its totals and a count for each pair of files", () => {
  const recorded = JSON.parse(readFileSync(BASELINE, "utf8"));
  expect(Number.isInteger(recorded.clones)).toBe(true);
  expect(Number.isInteger(recorded.lines)).toBe(true);
  for (const [pair, lines] of Object.entries(recorded.pairs)) {
    expect(pair).toMatch(/^(apps|packages)\/\S+ (apps|packages)\/\S+$/);
    expect(Number.isInteger(lines) && lines > 0).toBe(true);
  }
});
