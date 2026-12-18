import { expect, test } from "vitest";
import { draftPreview } from "./front.js";

test("a draft preview's address gives its app and file", () => {
  for (const [rest, any, atHelp] of [
    ["", undefined, undefined],
    ["_draft", undefined, { app: "help", file: "" }],
    ["_draft/", undefined, { app: "help", file: "" }],
    ["_draft/guide/start", undefined, { app: "help", file: "guide/start" }],
    ["/_draft", undefined, undefined],
    ["help/_draft", { app: "help", file: "" }, undefined],
    ["help/_draft/", { app: "help", file: "" }, undefined],
    ["help/_draft/guide/start", { app: "help", file: "guide/start" }, undefined],
    ["help/_drafts/guide", undefined, undefined],
    ["help/_draft_x", undefined, undefined],
    ["help/_draft/_draft/x", { app: "help", file: "_draft/x" }, undefined],
    ["a/b/_draft/c", { app: "a/b", file: "c" }, undefined],
    ["help/_draftx/_draft/y", { app: "help/_draftx", file: "y" }, undefined],
    ["help", undefined, undefined],
    ["help/guide", undefined, undefined],
    ["help/_draft/a\nb", undefined, undefined],
    ["he\nlp/_draft/a", undefined, undefined],
    ["help/_draft/a\u2028", undefined, undefined],
  ] as const) {
    expect(draftPreview(rest), rest).toEqual(any);
    expect(draftPreview(rest, "help"), rest).toEqual(atHelp);
  }
});

test("an address of 200 KB is read in under 500 ms", () => {
  for (const rest of [`${"/_draft".repeat(30_000)}\n`, `${"/_draftx".repeat(25_000)}`]) {
    const start = performance.now();
    const preview = draftPreview(rest);
    expect(performance.now() - start).toBeLessThan(500);
    expect(preview).toBeUndefined();
  }
});
