import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { belowTheFloor, functionRanges, MODULES, rangesExcept, score } from "./mutation.mjs";

const ROOT = join(import.meta.dirname, "..");

describe("the modules of the mutation tests", () => {
  test.each(MODULES.map((module) => [module.name, module]))(
    "%s names code and tests that exist",
    (_, module) => {
      for (const entry of module.mutate) {
        const file = typeof entry === "string" ? entry : entry.file;
        expect(existsSync(join(ROOT, file)), file).toBe(true);
        if (typeof entry !== "string") {
          // Each named function is found, so a rename fails here and not in the weekly run.
          const ranges = entry.functions
            ? functionRanges(file, entry.functions)
            : rangesExcept(file, entry.except);
          expect(ranges.length).toBeGreaterThan(0);
        }
      }
      expect(module.tests.length).toBeGreaterThan(0);
      for (const file of module.tests) {
        expect(existsSync(join(ROOT, file)), file).toBe(true);
        expect(file).toMatch(/\.test\.(ts|tsx|mjs)$/);
      }
      expect(module.floor).toBeGreaterThanOrEqual(0);
      expect(module.floor).toBeLessThanOrEqual(100);
    },
  );

  test("have names of their own", () => {
    const names = MODULES.map((module) => module.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test("the weekly workflow runs them", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/mutation.yml"), "utf8");
    expect(workflow).toContain("scripts/mutation.mjs plan --changed");
    expect(workflow).toContain("pnpm mutation --module");
    expect(workflow).toMatch(/schedule:/);
  });

  test("until 1.0.0, a pull request runs them only when labeled mutation (owner, 2026-12-19)", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/mutation.yml"), "utf8");
    expect(workflow).toContain("contains(github.event.pull_request.labels.*.name, 'mutation')");
    expect(workflow).not.toContain("'full-ci'");
    expect(workflow).not.toContain("changeset-release/main");
  });

  test("the workflow keeps what survived from the public: sealed, never cached, never in an issue", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/mutation.yml"), "utf8");
    expect(workflow).toContain('node scripts/fuzz/seal.mjs seal "reports/mutation/$MODULE"');
    expect(workflow).not.toMatch(/actions\/cache/);
    // Every artifact is the sealed report or the scores alone (and the scores are read back).
    const paths = [...workflow.matchAll(/^\s+path: (.+)$/gm)].map((match) => match[1]);
    expect(paths).toHaveLength(3);
    expect(paths[0]).toBe("reports/mutation/scores");
    expect(paths[1]).toMatch(/\/sealed\.json$/);
    expect(paths[2]).toBe("scores");
    expect(workflow).toContain("node scripts/mutation.mjs below scores");
  });
});

describe("the lines a module mutates", () => {
  const source = [
    "import x from 'y';",
    "export async function first(",
    "  a: string,",
    "): Promise<void> {",
    "  if (a) {",
    "  }",
    "}",
    "const one = (a: string) => a;",
    "const many = (a: string) =>",
    "  a;",
    "export const block = (",
    "  a: string,",
    ") => {",
    "  return a;",
    "};",
    "function last() {}",
    "",
  ].join("\n");

  test("a function runs from its head to the brace that closes it", () => {
    expect(functionRanges("f.ts", ["first", "one", "block"], source)).toEqual([
      "f.ts:2-7",
      "f.ts:8-8",
      "f.ts:11-15",
    ]);
  });

  test("a function that is not there is an error", () => {
    expect(() => functionRanges("f.ts", ["absent"], source)).toThrow(/no top-level function/);
  });

  test("a file but some functions is every other line", () => {
    expect(rangesExcept("f.ts", ["first", "block"], source)).toEqual([
      "f.ts:1-1",
      "f.ts:8-10",
      "f.ts:16-17",
    ]);
  });
});

describe("the score", () => {
  const mutant = (status, line = 1) => ({ status, location: { start: { line } } });

  test("is the share caught of those caught and missed, leaving out the rest", () => {
    const report = {
      files: {
        "a.ts": {
          mutants: [
            mutant("Killed"),
            mutant("Timeout"),
            mutant("Survived"),
            mutant("NoCoverage"),
            mutant("CompileError"),
            mutant("Ignored"),
          ],
        },
      },
    };
    expect(score(report)).toMatchObject({ total: 4, Killed: 1, Timeout: 1, score: 50 });
  });

  test("counts only the lines mutated now", () => {
    const report = { files: { "a.ts": { mutants: [mutant("Killed", 3), mutant("Survived", 9)] } } };
    expect(score(report, ["a.ts:1-5"]).score).toBe(100);
    expect(score(report, ["a.ts"]).score).toBe(50);
    expect(score({ files: {} }).score).toBe(100);
  });
});

describe("the weekly run's issue", () => {
  test("names each module below its floor and its score, and nothing else", () => {
    const folder = mkdtempSync(join(tmpdir(), "mutation-scores-"));
    try {
      // As the artifacts download: a folder for each module.
      const write = (module, score, floor) => {
        mkdirSync(join(folder, `mutation-score-${module}`));
        writeFileSync(
          join(folder, `mutation-score-${module}`, `${module}.json`),
          JSON.stringify({ module, score, floor }),
        );
      };
      write("rows", 71.234, 75);
      write("crypto", 99.5, 99);
      write("authorize", 60, 80);
      expect(belowTheFloor(folder)).toEqual([
        "- authorize: 60.00, below its floor of 80",
        "- rows: 71.23, below its floor of 75",
      ]);
      expect(belowTheFloor(join(folder, "none"))).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
