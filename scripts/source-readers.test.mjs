import { describe, expect, test } from "vitest";
import {
  ALWAYS,
  DOCS_ONLY,
  DOCS_ONLY_BUILT,
  docsOnlyPlan,
  looksLikeReader,
  NOT_READERS,
  plan,
  problems,
  testFiles,
  textsOf,
  WHEN,
} from "./source-readers.mjs";

describe("the tests that read the repository's files", () => {
  test("every one is listed, and every listed one is there (#333)", () => {
    expect(problems(testFiles(), (file) => textsOf(file))).toEqual([]);
  });

  test("the scans that missed #328's failures run whatever changed", () => {
    const docsOnly = plan(["packages/docs/content/start/intro.md"]);
    expect(docsOnly).toContain("apps/control-plane/src/product-words.test.ts");
    expect(docsOnly).toContain("apps/control-plane/src/path-lookups.test.ts");
    expect(docsOnly).toContain("apps/console/src/enforce.test.ts");
  });

  test("the budgets of the assistant's text run when a tool's text or a list it names changes", () => {
    for (const changed of [
      "apps/control-plane/src/kernel/assistant/read-tools.ts",
      "apps/control-plane/src/kernel/tools/workspace-tools.ts",
      "apps/control-plane/src/kernel/data/rows.ts",
    ]) {
      expect(plan([changed])).toEqual(
        expect.arrayContaining([
          "packages/cli/src/assistant-request-size.test.ts",
          "packages/cli/src/assistant-tools-fernhill.test.ts",
        ]),
      );
    }
  });

  test("a reader that takes longer runs when what it reads changes", () => {
    const always = ["a.test.ts"];
    const when = { "b.test.ts": ["examples/acme/"], "c.test.ts": ["packages/docs/"] };
    expect(plan(["apps/x.ts"], always, when)).toEqual(["a.test.ts"]);
    expect(plan(["examples/acme/src/x.ts", "packages/docs/content/a.md"], always, when)).toEqual([
      "a.test.ts",
      "b.test.ts",
      "c.test.ts",
    ]);
    expect(plan(["examples/fernhill/x.ts"], always, when)).toEqual(["a.test.ts"]);
  });

  test("a docs-only change runs just the readers of its paths (#337)", () => {
    expect(docsOnlyPlan(["docs/adr/0001.md", ".changeset/a.md"])).toEqual([
      "packages/manifest/src/name.test.ts",
    ]);
    expect(docsOnlyPlan(["SECURITY.md"])).toEqual([
      "apps/control-plane/src/console-session.test.ts",
      "packages/manifest/src/name.test.ts",
      "scripts/security-policy.test.mjs",
    ]);
    expect(docsOnlyPlan(["CHANGELOG.md"])).toContain("packages/docs/src/generators.test.ts");
    expect(docsOnlyPlan([])).toEqual([]);
    for (const test of Object.keys(DOCS_ONLY)) {
      expect(ALWAYS.includes(test) || test in WHEN).toBe(true);
    }
    for (const test of DOCS_ONLY_BUILT) expect(test in DOCS_ONLY).toBe(true);
  });

  test("a test that names a file by where it is looks like a reader", () => {
    const meta = ["import", "meta"].join(".");
    expect(looksLikeReader(`readFileSync(new URL("./a.css", ${meta}.url))`)).toBe(true);
    expect(looksLikeReader(`const here = ${meta}.dirname;`)).toBe(true);
    expect(looksLikeReader(`readFileSync(join(${"__dir" + "name"}, "x"))`)).toBe(true);
    expect(looksLikeReader(`readFileSync("../${"e2e"}/a.spec.ts")`)).toBe(true);
    expect(looksLikeReader(`expect(add(1, 2)).toBe(3);`)).toBe(false);
    // A repository's path in a string alone is data, not a read.
    expect(looksLikeReader(`const page = { path: "docs/guide/intro.md" };`)).toBe(false);
  });

  test("a reader in no list, a listed test that is not there, and one listed twice are problems", () => {
    const lists = { always: ["gone.test.ts", "twice.test.ts"], when: {}, notReaders: {} };
    lists.when["twice.test.ts"] = ["x/"];
    const files = ["new.test.ts", "plain.test.ts", "twice.test.ts"];
    const texts = {
      "new.test.ts": `readdirSync(${["import", "meta"].join(".")}.dirname)`,
      "plain.test.ts": "expect(1).toBe(1)",
      "twice.test.ts": "",
    };
    expect(problems(files, (file) => texts[file], lists)).toEqual([
      "gone.test.ts is listed, and there is no such test",
      "twice.test.ts is in more than one list",
      "new.test.ts reads the repository's files: list it in scripts/source-readers.mjs (ALWAYS, WHEN or NOT_READERS)",
    ]);
  });

  test("each entry says what it reads, or why it is not a reader", () => {
    for (const [, paths] of Object.entries(WHEN)) expect(paths.length).toBeGreaterThan(0);
    for (const [, why] of Object.entries(NOT_READERS)) expect(why.length).toBeGreaterThan(10);
    expect(new Set(ALWAYS).size).toBe(ALWAYS.length);
  });
});
