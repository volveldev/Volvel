import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { BASELINE, compare, measure } from "./duplication.mjs";

const clone = (a, aStart, b, bStart, lines = 10) => ({
  lines,
  first: { path: a, start: aStart, end: aStart + lines - 1 },
  second: { path: b, start: bStart, end: bStart + lines - 1 },
});

const today = [clone("a.ts", 1, "b.ts", 20), clone("c.ts", 5, "c.ts", 50, 6)];
const baseline = measure(today);

describe("measure", () => {
  test("counts the lines of each pair of files, whichever file jscpd names first", () => {
    expect(measure([...today, clone("b.ts", 40, "a.ts", 60, 5)])).toEqual({
      "a.ts b.ts": 15,
      "c.ts c.ts": 6,
    });
  });

  test("sorts the pairs by character, the same on every machine", () => {
    const found = [clone("b.ts", 1, "b.ts", 20), clone("a.ts", 1, "a.ts", 20)];
    expect(Object.keys(measure([...found, clone("B.ts", 1, "B.ts", 20)]))).toEqual([
      "B.ts B.ts",
      "a.ts a.ts",
      "b.ts b.ts",
    ]);
  });
});

describe("compare", () => {
  test("passes what the baseline holds, wherever its clones moved", () => {
    const moved = [clone("b.ts", 3, "a.ts", 90), clone("c.ts", 7, "c.ts", 52, 6)];
    expect(compare(moved, baseline)).toEqual([]);
  });

  test("fails a new clone, naming both places and what to do instead", () => {
    const problems = compare([...today, clone("d.ts", 3, "e.ts", 40, 40)], baseline);
    expect(problems[0]).toBe("More duplicated code than scripts/duplication.json says:");
    expect(problems).toContain("  d.ts e.ts: 40 lines, where it says 0");
    expect(problems).toContain("    d.ts:3-42 and e.ts:40-79 (40 lines)");
    expect(problems.join("\n")).not.toMatch(/a\.ts:1/);
    expect(problems.at(-1)).toMatch(/Reuse the code that was there first/);
    expect(problems.at(-1)).toMatch(/node scripts\/duplication\.mjs record/);
  });

  test("names every clone of a pair that has a new one", () => {
    const problems = compare([...today, clone("b.ts", 60, "a.ts", 80, 7)], baseline);
    expect(problems).toContain("  a.ts b.ts: 17 lines, where it says 10");
    expect(problems).toContain("    a.ts:1-10 and b.ts:20-29 (10 lines)");
    expect(problems).toContain("    b.ts:60-66 and a.ts:80-86 (7 lines)");
  });

  test("fails a clone that grew longer", () => {
    const problems = compare([clone("a.ts", 1, "b.ts", 20, 14), today[1]], baseline);
    expect(problems[0]).toMatch(/^More duplicated code/);
    expect(problems).toContain("    a.ts:1-14 and b.ts:20-33 (14 lines)");
  });

  test("fails a new clone of the size of one that went away", () => {
    const problems = compare([clone("d.ts", 3, "e.ts", 40), today[1]], baseline);
    expect(problems).toContain("  d.ts e.ts: 10 lines, where it says 0");
    expect(problems).toContain("  a.ts b.ts: 0 lines, where it says 10");
    expect(problems.join("\n")).toMatch(/Reuse the code that was there first/);
  });

  test("fails a removed clone until the baseline comes down", () => {
    expect(compare([today[0]], baseline)).toEqual([
      "Less duplicated code than scripts/duplication.json says:",
      "  c.ts c.ts: 0 lines, where it says 6",
      "Bring the baseline down: run `node scripts/duplication.mjs record` and commit scripts/duplication.json.",
    ]);
  });

  test("fails a clone that got shorter until the baseline comes down", () => {
    const problems = compare([clone("a.ts", 1, "b.ts", 20, 7), today[1]], baseline);
    expect(problems[0]).toMatch(/^Less duplicated code/);
    expect(problems).toContain("  a.ts b.ts: 7 lines, where it says 10");
  });
});

test("the baseline holds a count for each pair of files, sorted, and nothing else", () => {
  const recorded = JSON.parse(readFileSync(BASELINE, "utf8"));
  for (const [pair, lines] of Object.entries(recorded)) {
    expect(pair).toMatch(/^(apps|packages)\/\S+ (apps|packages)\/\S+$/);
    expect(Number.isInteger(lines) && lines > 0).toBe(true);
  }
  expect(Object.keys(recorded)).toEqual(Object.keys(recorded).sort());
});
