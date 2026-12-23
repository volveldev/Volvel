import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { formatted } from "./baseline.mjs";
import { BASELINE as DUPLICATION } from "./duplication.mjs";
import { BASELINE as UNUSED } from "./unused.mjs";

test.each([DUPLICATION, UNUSED])("%s recorded again as it is does not change", (path) => {
  const held = readFileSync(path, "utf8");
  expect(formatted(path, JSON.parse(held))).toBe(held);
});
