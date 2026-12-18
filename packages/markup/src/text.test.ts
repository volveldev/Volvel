import { expect, test } from "vitest";
import { parse } from "./parse.js";
import { renderText } from "./text.js";

const timed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

test("the words of a page with a long line are found in under 500 ms", () => {
  const tree = parse(`Before.\n\n\`\`\`\n${" ".repeat(200_000)}x\n\`\`\`\n\nAfter.\n`);
  let text = "";
  expect(timed(() => (text = renderText(tree)))).toBeLessThan(500);
  expect(text.startsWith("Before.\n\n")).toBe(true);
  expect(text.endsWith("x\n\nAfter.")).toBe(true);
});

test("the words of a page of 40,000 short paragraphs are found in under 500 ms", () => {
  const tree = parse(Array.from({ length: 40_000 }, (_, index) => `Line ${index}.`).join("\n\n"));
  let text = "";
  expect(timed(() => (text = renderText(tree)))).toBeLessThan(500);
  expect(text.startsWith("Line 0.\n\nLine 1.\n\n")).toBe(true);
  expect(text.endsWith("\n\nLine 39999.")).toBe(true);
});

test("blocks are parted by one blank line, whatever spaces end the block before", () => {
  const tree = parse("```\na  \n\n\n```\n\nNext.\n\n- one\n- two\n\nLast.");
  expect(renderText(tree)).toBe("a\n\nNext.\n\n- one\n- two\n\nLast.");
});

test("spaces and tabs at the end of a line are dropped, and those inside it are kept", () => {
  const tree = parse("```\na \t \nb  c\t\n  d\n```\n");
  expect(renderText(tree)).toBe("a\nb  c\n  d");
});
