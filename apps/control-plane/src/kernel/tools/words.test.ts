import { expect, test } from "vitest";
import { inputWords, inSentenceOrder, valueWords } from "./words.js";

const names = (input: Record<string, unknown>, summary: string) =>
  inSentenceOrder(Object.entries(input), summary).map(([name]) => name);

test("inputs are in the order the sentence says them, whatever order they were kept in (#931)", () => {
  const given = { quantity: 40, sku: "A-102", clinic_id: "north" };
  const kept = { sku: "A-102", quantity: 40, clinic_id: "north" };
  expect(names(kept, `Start \`inventory/reorder\`${inputWords(given)}.`)).toEqual([
    "quantity",
    "sku",
    "clinic_id",
  ]);
});

test("a value that holds another input's name does not move that input", () => {
  const given = { note: "with sku 1, sku 2", quantity: 3, sku: "A" };
  const kept = { sku: "A", note: given.note, quantity: 3 };
  expect(names(kept, `Use \`t\`${inputWords(given)}.`)).toEqual(["note", "quantity", "sku"]);
});

test("a sentence of the tool's own names an input by its value; one it does not name is last", () => {
  const kept = { why: "late", node: "stock", path: "inventory/reorder" };
  expect(names(kept, "Pause the flow `inventory/reorder`, at `stock`.")).toEqual([
    "path",
    "node",
    "why",
  ]);
});

test("what an input's value holds is in the order the sentence says it too", () => {
  const given = {
    lines: [
      { quantity: 2, sku: "A" },
      { sku: "B", quantity: 5 },
    ],
    address: { street: "Hill 1", city: "Bath", at: { floor: 2, door: "b" } },
  };
  // As the database gives it back: the shorter key first.
  const kept = {
    lines: [
      { sku: "A", quantity: 2 },
      { sku: "B", quantity: 5 },
    ],
    address: { at: { door: "b", floor: 2 }, city: "Bath", street: "Hill 1" },
  };
  const shown = inSentenceOrder(Object.entries(kept), `Use \`t\`${inputWords(given)}.`);
  expect(shown.map(([name, value]) => [name, valueWords(name, value)])).toEqual([
    ["lines", "((quantity 2, sku A), (sku B, quantity 5))"],
    ["address", "(street Hill 1, city Bath, at (floor 2, door b))"],
  ]);
});
