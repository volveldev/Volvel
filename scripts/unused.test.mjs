import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { BASELINE, collect, compare, counts, KINDS } from "./unused.mjs";

/** One file's entry in knip's JSON report, with every kind empty but those given. */
const issue = (file, kinds) => ({
  file,
  owners: [],
  ...Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, []])),
  ...kinds,
});
const named = (...names) => names.map((name) => ({ name, line: 1, col: 1, pos: 0 }));

const report = {
  issues: [
    issue("b.ts", { exports: named("two", "one"), types: named("Shape") }),
    issue("a.ts", { exports: named("three") }),
    issue("c.ts", {
      duplicates: [named("Builder", "OldBuilder")],
    }),
  ],
};
const baseline = collect(report);

describe("collect", () => {
  test("holds each kind by file, both sorted, and leaves out what has none", () => {
    expect(baseline).toEqual({
      exports: { "a.ts": ["three"], "b.ts": ["one", "two"] },
      types: { "b.ts": ["Shape"] },
      duplicates: { "c.ts": ["Builder | OldBuilder"] },
    });
    expect(Object.keys(baseline.exports)).toEqual(["a.ts", "b.ts"]);
    expect(counts(baseline)).toEqual({ exports: 3, types: 1, duplicates: 1 });
  });
});

describe("compare", () => {
  test("passes what the baseline holds, in whatever order knip reports it", () => {
    const again = collect({ issues: [...report.issues].reverse() });
    expect(compare(again, baseline)).toEqual([]);
  });

  test("fails a new export nobody imports, naming it and what to do instead", () => {
    const now = collect({
      issues: [...report.issues, issue("d.ts", { exports: named("unusedHelper") })],
    });
    const problems = compare(now, baseline);
    expect(problems).toEqual(["New unused exports (1):", "  d.ts: unusedHelper", KINDS.exports]);
    expect(KINDS.exports).toMatch(/public API of a published package/);
  });

  test("fails a new dependency nobody imports, and a new unused file", () => {
    const now = collect({
      issues: [
        ...report.issues,
        issue("packages/x/package.json", { dependencies: named("left-pad") }),
        issue("packages/x/src/old.ts", { files: named("packages/x/src/old.ts") }),
      ],
    });
    const problems = compare(now, baseline);
    expect(problems).toContain("New unused dependencies (1):");
    expect(problems).toContain("  packages/x/package.json: left-pad");
    expect(problems).toContain(KINDS.dependencies);
    expect(problems).toContain("New unused files (1):");
    expect(problems).toContain("  packages/x/src/old.ts");
    expect(KINDS.dependencies).toMatch(/ignoreDependencies/);
  });

  test("fails what is no longer unused but still listed: the list only shrinks", () => {
    const now = collect({
      issues: [issue("b.ts", { exports: named("two"), types: named("Shape") }), report.issues[2]],
    });
    const problems = compare(now, baseline);
    expect(problems[0]).toBe("No longer unused, but still in scripts/unused.json (2):");
    expect(problems).toContain("  a.ts: three (exports)");
    expect(problems).toContain("  b.ts: one (exports)");
    expect(problems.at(-1)).toMatch(/node scripts\/unused\.mjs record/);
  });

  test("an export that moves to another file is new there and gone here", () => {
    const now = collect({
      issues: [
        issue("b.ts", { exports: named("one", "two"), types: named("Shape") }),
        issue("e.ts", { exports: named("three") }),
        report.issues[2],
      ],
    });
    const problems = compare(now, baseline);
    expect(problems).toContain("  e.ts: three");
    expect(problems).toContain("  a.ts: three (exports)");
  });
});

describe("the baseline", () => {
  const saved = JSON.parse(readFileSync(BASELINE, "utf8"));

  test("holds only kinds the check reads, as sorted lists by sorted file", () => {
    for (const [kind, files] of Object.entries(saved)) {
      expect(Object.keys(KINDS)).toContain(kind);
      expect(Object.keys(files)).toEqual(Object.keys(files).toSorted());
      for (const names of Object.values(files)) expect(names).toEqual(names.toSorted());
    }
  });

  test("lists no unused file, dependency or unlisted dependency: those are fixed, or ignored in knip.jsonc with why", () => {
    for (const kind of ["files", "dependencies", "devDependencies", "unlisted", "binaries"]) {
      expect(saved[kind]).toBeUndefined();
    }
  });
});
