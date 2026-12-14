import { expect, test } from "vitest";
import {
  FOLDER_TITLE_WEIGHT,
  filter,
  fold,
  jaroWinkler,
  MATCH_THRESHOLD,
  matches,
  matchRanges,
  type Placed,
  PREFIX_LIMIT,
  PREFIX_SCALE,
  placedMatcher,
  rank,
  rankPlaced,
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
  // About 10 ms on a laptop. A busy CI machine once took 95 ms, so the bound is 200: it still
  // catches a ranking ten times slower.
  expect(times[2]).toBeLessThan(200);
});

test("a field's weight scales what a match in it scores", () => {
  const items = [
    { a: "stock", b: "" },
    { a: "", b: "stock" },
  ];
  // Weighed alike, the first in the list comes first; the second field weighed less, the same.
  expect(rank("stock", items, ["a", "b"], [1, 0.5]).map((one) => one.a)).toEqual(["stock", ""]);
  // The first weighed less: the second comes first.
  expect(rank("stock", items, ["a", "b"], [0.5, 1]).map((one) => one.a)).toEqual(["", "stock"]);
});

test("in folders, a title and a path weigh the same and a folder's title less (decision 0031)", () => {
  // Fernhill's folders, with the titles their folder.yaml give. Folders come first, as search
  // lists them, so a folder and a thing at its path that score the same keep the folder first.
  const things: (Placed & { kind: string })[] = [
    { kind: "folder", path: "inventory", title: "Inventory", folderTitles: null },
    { kind: "folder", path: "agent", title: "Phone assistant", folderTitles: null },
    { kind: "flow", path: "inventory/reorder", title: "Reorder stock", folderTitles: "Inventory" },
    { kind: "table", path: "inventory", title: null, folderTitles: null },
    { kind: "script", path: "agent/low-stock", title: null, folderTitles: "Phone assistant" },
    {
      kind: "doc",
      path: "handbook/front-desk/checking-in",
      title: "Checking in",
      folderTitles: "Fernhill handbook Front desk",
    },
  ];
  const named = (query: string) =>
    rankPlaced(query, things, (one) => one).map((one) => `${one.kind} ${one.path}`);
  // "inventory": the folder by its title and its path, the table by its path, then what is in it.
  expect(named("inventory")).toEqual([
    "folder inventory",
    "table inventory",
    "flow inventory/reorder",
  ]);
  // The folder's title finds the folder first, then what is in it, which matches by that title only.
  expect(named("phone assistant")).toEqual(["folder agent", "script agent/low-stock"]);
  expect(named("handbook")[0]).toBe("doc handbook/front-desk/checking-in");
  // A thing's own title is found as its path is.
  expect(named("reorder stock")).toEqual(["flow inventory/reorder"]);
  const scoreOf = placedMatcher<Placed>("phone", (one) => one);
  expect(scoreOf({ path: "agent", title: "Phone assistant" })).toBeGreaterThan(
    scoreOf({ path: "agent/low-stock", folderTitles: "Phone assistant" }),
  );
  expect(FOLDER_TITLE_WEIGHT).toBeLessThan(1);
});
