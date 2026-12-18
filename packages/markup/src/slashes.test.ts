import { describe, expect, test } from "vitest";
import { trimSlashes, trimTrailingSlashes } from "./slashes.js";

const timed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

/** Each text, without the slashes at its end, and without those at either end. */
const TEXTS: [string, string, string][] = [
  ["", "", ""],
  ["/", "", ""],
  ["///", "", ""],
  ["a", "a", "a"],
  ["a/", "a", "a"],
  ["a//", "a", "a"],
  ["/a", "/a", "a"],
  ["//a//", "//a", "a"],
  ["a/b", "a/b", "a/b"],
  ["/a/b/", "/a/b", "a/b"],
  ["a//b//", "a//b", "a//b"],
  ["./a/", "./a", "./a"],
  [" / ", " / ", " / "],
];

describe("slashes at the ends of a text", () => {
  test("they come off, and the slashes inside stay", () => {
    for (const [text, trailing, both] of TEXTS) {
      expect(trimTrailingSlashes(text), text).toBe(trailing);
      expect(trimSlashes(text), text).toBe(both);
    }
  });

  test("a long text is trimmed in under 500 ms", () => {
    const text = `a${"/".repeat(200_000)}b`;
    expect(timed(() => trimTrailingSlashes(text))).toBeLessThan(500);
    expect(timed(() => trimSlashes(text))).toBeLessThan(500);
    expect(trimSlashes(text)).toBe(text);
    expect(trimTrailingSlashes(`${text}///`)).toBe(text);
  });
});
