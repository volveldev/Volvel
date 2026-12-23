import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/**
 * In Postgres a column wins over a table's alias of the same name, so over a table whose columns a
 * person names, `to_jsonb(t)` can be one column (#1114).
 */

test("no query names a whole row by an alias alone: a column of the same name would be read instead", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      if (name === "node_modules" || name === "dist") continue;
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.(test|suite)\.tsx?$/.test(name)) files.push(path);
    }
  };
  for (const area of ["apps", "packages"]) {
    for (const name of readdirSync(join(root, area))) {
      const src = join(root, area, name, "src");
      if (statSync(src, { throwIfNoEntry: false })) walk(src);
    }
  }
  expect(files.length).toBeGreaterThan(500);
  // `alias.*` is always the whole row. An alias that begins with vx_ is one no column has.
  const alone =
    /\b(?:to_jsonb?|row_to_json|jsonb?_agg|array_agg|jsonb?_build_array)\(\s*(?!vx_)[a-z][a-z0-9_]*\s*\)/g;
  // The audit archive writes Volvel's own columns, none of them named as its alias. #1121 changes it.
  const later = join(root, "apps/control-plane/src/kernel/retention.ts");
  const checked = files.filter((path) => path !== later);
  expect(checked).toHaveLength(files.length - 1);
  const found = checked.flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(alone)].map(
      ([text]) => `${relative(root, path)}: ${text}`,
    ),
  );
  expect(found, "write alias.* for a whole row, or table.column for a column").toEqual([]);
});
