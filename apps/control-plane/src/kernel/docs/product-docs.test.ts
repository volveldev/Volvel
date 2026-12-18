import { expect, test } from "vitest";
import { docAddress } from "./product-docs.js";

const timed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

test("a docs address is read as a path", () => {
  expect(docAddress("/docs/build/forms/")).toBe("build/forms");
  expect(docAddress("https://volvel.dev/docs/build/forms.md#fields")).toBe("build/forms");
  expect(docAddress("?help=build%2Fforms")).toBe("build/forms");
  expect(docAddress("build/forms?x=1")).toBe("build/forms");
  expect(docAddress("a?b\nc?d")).toBe("a?b\nc");
  expect(docAddress("build//")).toBe("build");
});

test("an address of 200 KB is read in under 500 ms", () => {
  const slashes = `a${"/".repeat(200_000)}b`;
  const queries = `${"?".repeat(200_000)}\nx`;
  expect(timed(() => docAddress(slashes))).toBeLessThan(500);
  expect(timed(() => docAddress(queries))).toBeLessThan(500);
});
