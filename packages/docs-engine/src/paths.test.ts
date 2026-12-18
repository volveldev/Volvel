import { expect, test } from "vitest";
import { buildDocSet, changelogOf, readPage, redirectedPath } from "./index.js";

const timed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

const LONG = `a${"/".repeat(200_000)}b`;

test("an old address with slashes at its end still finds the page", () => {
  expect(redirectedPath({ "old/page": "new/page" }, "old/page//")).toBe("new/page");
});

test("a long old address is answered in under 500 ms", () => {
  expect(timed(() => redirectedPath({ "old/page": "new/page" }, LONG))).toBeLessThan(500);
});

test("a long changelog folder is answered in under 500 ms", () => {
  const { set } = buildDocSet([
    readPage("changelog/2026-01-01-one", "---\ntitle: One\n---\n\nOne.\n").entry,
  ]);
  expect(changelogOf(set, { folder: "/changelog/" })).toHaveLength(1);
  expect(timed(() => changelogOf(set, { folder: LONG }))).toBeLessThan(500);
});
