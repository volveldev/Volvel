import { expect, test } from "vitest";
import { bounded } from "./assistant/read-tools.js";
import { cutUtf8 } from "./utf8-cut.js";

const timed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

test("text that fits is kept whole", () => {
  expect(cutUtf8("héllo", 6)).toEqual({ text: "héllo", cut: false });
});

test("a cut never falls inside a character", () => {
  // "é" is two bytes, "€" three and "😀" four.
  expect(cutUtf8("aé", 2)).toEqual({ text: "a", cut: true });
  expect(cutUtf8("a€b", 3)).toEqual({ text: "a", cut: true });
  expect(cutUtf8("a€b", 4)).toEqual({ text: "a€", cut: true });
  expect(cutUtf8("a😀b", 4)).toEqual({ text: "a", cut: true });
  expect(cutUtf8("a😀b", 5)).toEqual({ text: "a😀", cut: true });
  expect(cutUtf8("😀", 0)).toEqual({ text: "", cut: true });
});

test("a replacement character that was in the text is kept", () => {
  expect(cutUtf8("ab\uFFFDcd", 5)).toEqual({ text: "ab\uFFFD", cut: true });
});

test("a long text is cut in under 500 ms", () => {
  const kept = `${"\uFFFD".repeat(66_000)}x`;
  let result = { text: "", cut: false };
  expect(
    timed(() => (result = cutUtf8(`${kept}${"y".repeat(1_000)}`, 66_000 * 3 + 1))),
  ).toBeLessThan(500);
  expect(result).toEqual({ text: kept, cut: true });
});

test("a long answer to the assistant is cut in under 500 ms", () => {
  const kept = `${"\uFFFD".repeat(66_000)}x`;
  let result: unknown;
  // The answer's JSON starts with a quote mark.
  expect(
    timed(() => (result = bounded(`${kept}${"y".repeat(1_000)}`, 1 + 66_000 * 3 + 1))),
  ).toBeLessThan(500);
  expect((result as { start: string }).start).toBe(`"${kept}`);
});
