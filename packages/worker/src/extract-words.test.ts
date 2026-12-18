import { expect, test } from "vitest";
import { withoutNothingWritten } from "./extract.js";

test("the closing words of a refusal come off, with the white space before them", () => {
  for (const [message, kept] of [
    ["", ""],
    ["Nothing was written.", ""],
    ["The value is too long. Nothing was written.", "The value is too long."],
    ["The value is too long.  \n Nothing was written.", "The value is too long."],
    ["The value is too long.Nothing was written.", "The value is too long."],
    [
      "The value is too long. Nothing was written. ",
      "The value is too long. Nothing was written. ",
    ],
    ["The value is too long. Nothing was written", "The value is too long. Nothing was written"],
    ["Nothing was written. Nothing was written.", "Nothing was written."],
  ] as const) {
    expect(withoutNothingWritten(message), message).toBe(kept);
  }
});

test("a long refusal is read in under 500 ms", () => {
  const message = `x${" ".repeat(200_000)}y`;
  const start = performance.now();
  const read = withoutNothingWritten(message);
  expect(performance.now() - start).toBeLessThan(500);
  expect(read).toBe(message);
});
