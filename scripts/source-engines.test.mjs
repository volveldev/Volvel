import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engineTests, importsOf, plan, reachOf } from "./source-engines.mjs";

describe("the tests that need MySQL and SQL Server", () => {
  test("include the helpers' own smoke test", () => {
    expect(engineTests()).toContain("packages/db/src/testing-sources.test.ts");
  });

  test("a change to the helpers reaches it, and one to a screen or the docs does not", () => {
    expect(plan(["packages/db/src/testing-sources.ts"])).toContain(
      "packages/db/src/testing-sources.test.ts",
    );
    expect(plan(["apps/console/src/App.tsx", "docs/master-spec.md"])).toEqual([]);
  });
});

describe("the plan, on a repository of its own", () => {
  let root;
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const TESTS = ["packages/worker/src/mysql.test.ts", "apps/cp/src/plain.test.ts"];

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "source-engines-"));
    write(
      "packages/db/package.json",
      JSON.stringify({
        name: "@volvel/db",
        exports: {
          ".": { default: "./dist/index.js" },
          "./testing-sources": { default: "./dist/testing-sources.js" },
        },
      }),
    );
    write("packages/db/src/index.ts", "export const x = 1;");
    write("packages/db/src/testing-sources.ts", 'import { x } from "./index.js";');
    write("packages/db/src/other.ts", "");
    write("packages/sdk/package.json", JSON.stringify({ name: "@volvel/sdk", exports: {} }));
    write("packages/sdk/src/index.ts", "");
    write("packages/worker/package.json", JSON.stringify({ name: "@volvel/worker" }));
    write("packages/worker/src/reader/index.ts", 'export * from "../dialect.js";');
    write("packages/worker/src/dialect.ts", "");
    write("packages/worker/src/unrelated.ts", "");
    write(
      "packages/worker/src/mysql.test.ts",
      [
        'import { createTestMysql } from "@volvel/db/testing-sources";',
        'import { read } from "./reader";',
        // Split, so that this file is not taken for one that calls it.
        `test("x", async (context) => { await createTestM${"ysql"}(context); });`,
        'import "@volvel/sdk/unknown";',
        'const later = await import("./dialect.js");',
      ].join("\n"),
    );
    write("apps/cp/package.json", JSON.stringify({ name: "@volvel/cp" }));
    write("apps/cp/src/plain.test.ts", 'import "@volvel/db";');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("finds the tests by their use of the helpers", () => {
    expect(engineTests(root, TESTS)).toEqual(["packages/worker/src/mysql.test.ts"]);
  });

  test("follows relative imports, a directory's index, and a package's export to its source", () => {
    const { files, dirs } = reachOf("packages/worker/src/mysql.test.ts", root);
    expect([...files].sort()).toEqual([
      "packages/db/src/index.ts",
      "packages/db/src/testing-sources.ts",
      "packages/worker/src/dialect.ts",
      "packages/worker/src/mysql.test.ts",
      "packages/worker/src/reader/index.ts",
    ]);
    // An export it cannot tell: the whole package.
    expect([...dirs]).toEqual(["packages/sdk/"]);
  });

  test("runs a test when the change reaches it, and none when it reaches none", () => {
    const tests = engineTests(root, TESTS);
    expect(plan(["packages/db/src/index.ts"], root, tests)).toEqual(tests);
    expect(plan(["packages/worker/src/dialect.ts"], root, tests)).toEqual(tests);
    expect(plan(["packages/sdk/src/index.ts"], root, tests)).toEqual(tests);
    expect(plan(["packages/worker/src/mysql.test.ts"], root, tests)).toEqual(tests);
    expect(
      plan(["packages/db/src/other.ts", "packages/worker/src/unrelated.ts"], root, tests),
    ).toEqual([]);
    expect(plan(["docs/a.md", ""], root, tests)).toEqual([]);
    expect(plan(["scripts/source-engines.mjs"], root, tests)).toEqual(tests);
  });

  test("reads every form of import", () => {
    expect(
      importsOf(
        [
          'import a from "a";',
          "import { b } from 'b';",
          'import "c";',
          'export * from "d";',
          'await import("e");',
          'vi.mock("f", () => ({}));',
        ].join("\n"),
      ),
    ).toEqual(["a", "b", "c", "d", "e", "f"]);
  });
});
