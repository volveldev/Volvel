import { expect, test } from "vitest";
import {
  filter,
  fold,
  jaroWinkler,
  MATCH_THRESHOLD,
  matches,
  matchRanges,
  PREFIX_LIMIT,
  PREFIX_SCALE,
  rank,
  score,
} from "./fuzzy.js";

const near = (value: number, expected: number) => expect(value).toBeCloseTo(expected, 3);

test("Jaro-Winkler gives the known scores for known pairs", () => {
  near(jaroWinkler("MARTHA", "MARHTA"), 0.961);
  near(jaroWinkler("DIXON", "DICKSONX"), 0.813);
  near(jaroWinkler("DWAYNE", "DUANE"), 0.84);
  expect(jaroWinkler("same", "same")).toBe(1);
  expect(jaroWinkler("abc", "xyz")).toBe(0);
  expect(jaroWinkler("", "abc")).toBe(0);
  expect(PREFIX_SCALE).toBe(0.1);
  expect(PREFIX_LIMIT).toBe(4);
});

test("case and accents are folded away", () => {
  expect(fold("Café Crème")).toBe("cafe creme");
  expect(fold("ÅNGSTRÖM")).toBe("angstrom");
  expect(score("CAFE", "café")).toBeGreaterThanOrEqual(1);
  expect(score("creme", "Crème brûlée")).toBeGreaterThanOrEqual(1);
  expect(matches("cafe", "Le Café")).toBe(true);
});

test("a path matches whole and by its parts", () => {
  expect(score("invoice", "flows/invoice")).toBeGreaterThan(score("invoice", "flows/invoices"));
  // A typo still finds it, below the exact match.
  const typo = score("invoce", "flows/invoice");
  expect(typo).toBeGreaterThanOrEqual(MATCH_THRESHOLD);
  expect(typo).toBeLessThan(1);
  expect(score("flws/invoce", "flows/invoice")).toBeGreaterThanOrEqual(MATCH_THRESHOLD);
  expect(score("front desk", "access/front-desk-book")).toBeGreaterThanOrEqual(1);
});

test("every word of a query must match, each in some field", () => {
  const items = [
    { path: "billing/chase-unpaid", description: "Reminds owners of an unpaid invoice" },
    { path: "billing/exam-fee", description: "The fee for an exam" },
  ];
  expect(rank("chase invoce", items, ["path", "description"]).map((one) => one.path)).toEqual([
    "billing/chase-unpaid",
  ]);
  expect(rank("chase exam", items, ["path", "description"])).toEqual([]);
  expect(rank("biling", items, ["path", "description"])).toHaveLength(2);
});

test("an exact part always ranks above a near spelling", () => {
  const names = ["flows/invoices-old", "flows/invoce-draft", "flows/invoice"];
  expect(rank("invoice", names, [(one) => one])).toEqual([
    "flows/invoice",
    "flows/invoices-old",
    "flows/invoce-draft",
  ]);
  // A part's start ranks above the same word in the middle of a part.
  expect(rank("order", ["inventory/reorder", "supplies/order_lines"], [(one) => one])).toEqual([
    "supplies/order_lines",
    "inventory/reorder",
  ]);
});

test("the threshold keeps near spellings and drops what is only alike", () => {
  // Found, from Fernhill's names.
  for (const [typed, name] of [
    ["invoce", "invoices"],
    ["apointments", "appointments/completed"],
    ["remindr", "reminders/hourly"],
    ["regstration", "registrations/new-client"],
    ["inventroy", "inventory/reorder"],
    ["handbok", "docs/handbook/index"],
    ["clnic", "revenue/clinic_summary"],
  ] as const) {
    expect(matches(typed, name), `${typed} finds ${name}`).toBe(true);
  }
  // Not found.
  for (const [typed, name] of [
    ["flow", "fold"],
    ["order", "other"],
    ["paid", "pets"],
    ["xyz", "lab/results"],
    // A word shorter than three letters is matched only as it is typed.
    ["lb", "lab/results"],
    // So is a word with a digit: another number is not a misspelling of it.
    ["person250", "person25@paging.example"],
    ["person250-abc@paging.example", "person251-abc@paging.example"],
    ["2026", "2025-report"],
  ] as const) {
    expect(matches(typed, name), `${typed} does not find ${name}`).toBe(false);
  }
  expect(matches("person250-abc@paging.example", "person250-abc@paging.example")).toBe(true);
  expect(matches("person250 pagng", "person250-abc@paging.example")).toBe(true);
  expect(MATCH_THRESHOLD).toBe(0.85);
});

test("rank orders best first; filter keeps the list's own order", () => {
  const names = ["reports/invoices-by-month", "invoices", "billing/invoce-old", "pets"];
  expect(rank("invoices", names, [(one) => one])).toEqual([
    "invoices",
    "reports/invoices-by-month",
    "billing/invoce-old",
  ]);
  expect(filter("invoices", names, [(one) => one])).toEqual([
    "reports/invoices-by-month",
    "invoices",
    "billing/invoce-old",
  ]);
  // An empty query keeps everything, in order.
  expect(rank("  ", names, [(one) => one])).toEqual(names);
  expect(filter("", names, [(one) => one])).toEqual(names);
});

test("a field may be missing, a list or a function", () => {
  const items = [
    { name: "nightly", tags: ["billing", "reports"], note: null },
    { name: "hourly", tags: [], note: undefined },
  ];
  expect(rank("reprts", items, ["name", "tags", "note"]).map((one) => one.name)).toEqual([
    "nightly",
  ]);
  expect(rank("HOURLY", items, [(one) => one.name.toUpperCase()])).toHaveLength(1);
});

test("the matched characters are given as ranges of the original text", () => {
  expect(matchRanges("invoice", "flows/Invoice")).toEqual([[6, 13]]);
  // Accents keep the original's places.
  expect(matchRanges("cafe", "Le Café")).toEqual([[3, 7]]);
  // A near spelling marks the characters it shares.
  expect(matchRanges("invoce", "flows/invoice")).toEqual([
    [6, 10],
    [11, 13],
  ]);
  expect(matchRanges("", "anything")).toEqual([]);
  expect(matchRanges("zzz", "anything")).toEqual([]);
});

test("ranking 5,000 items is quick", () => {
  const items = Array.from({ length: 5000 }, (_, at) => ({
    path: `flows/area-${at % 50}/invoice-export-${at}`,
    description: `Sends the monthly invoice to each customer of clinic ${at}`,
  }));
  rank("warm up", items, ["path", "description"]);
  const times: number[] = [];
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    const found = rank("invoce exprt", items, ["path", "description"]);
    times.push(performance.now() - start);
    expect(found).toHaveLength(5000);
  }
  times.sort((a, b) => a - b);
  // About 10 ms on a laptop; the bound is loose for a busy CI machine.
  expect(times[2]).toBeLessThan(80);
});
