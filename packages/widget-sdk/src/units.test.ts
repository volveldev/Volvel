import { describe, expect, test } from "vitest";
import type { PageFilter, PageWidget } from "./page.js";
import { type FormatColumn, filterFormats, keptNumber, shownNumber } from "./units.js";

const usd = { style: "currency", currency: "USD", minorUnits: true } as const;
const percent = { style: "percent" } as const;

test.each([
  [10000, usd, 100],
  [0.25, percent, 25],
  [0.07, percent, 7],
  [0.145, percent, 14.5],
  [1999, usd, 19.99],
  [1250, { style: "number", minorUnits: true } as const, 12.5],
  [12, undefined, 12],
])("%s is shown as another number and kept as itself", (kept, format, shown) => {
  expect(shownNumber(kept, format)).toBe(shown);
  expect(keptNumber(shown, format)).toBe(kept);
});

describe("how a page's number filters are typed", () => {
  const columns: Record<string, FormatColumn> = {
    "stays.fee": { type: "integer", description: "What is owed, in cents." },
    "stays.nights": { type: "integer" },
    "stays.share": { type: "number" },
    "stays.owner": { type: "text", references: "owners" },
    "owners.debt": { type: "integer", description: "Debt, in cents." },
    "bills.total": { type: "number", description: "The total in dollars." },
  };
  const filter: PageFilter[] = [{ name: "least", type: "number" }];
  const widget = (table: string, column: string, config: object = {}): PageWidget =>
    ({
      id: `${table}-${column}`,
      type: "core/table",
      at: { x: 0, y: 0, w: 6, h: 4 },
      data: { rows: { source: { visual: { table } }, filters: [{ filter: "least", column }] } },
      config,
    }) as PageWidget;
  const of = (...widgets: PageWidget[]) =>
    filterFormats(widgets, filter, (table, column) => columns[`${table}.${column}`]).least;

  test("as the table's definition says, or the widget's own format", () => {
    expect(of(widget("stays", "fee"))).toEqual(usd);
    expect(
      of(widget("stays", "share", { columns: [{ column: "share", format: percent }] })),
    ).toEqual(percent);
    expect(of(widget("stays", "nights"))).toBeUndefined();
  });

  test("by the format that another widget of the page gives the column", () => {
    const shows = {
      ...widget("stays", "share", { columns: [{ column: "share", format: percent }] }),
      data: { rows: { source: { visual: { table: "stays" } } } },
    } as PageWidget;
    expect(of(widget("stays", "share"), shows)).toEqual(percent);
  });

  test("a column of the row it points to is that table's", () => {
    expect(of(widget("stays", "owner.debt"))).toEqual(usd);
  });

  test("a column that the caller may not read is not looked at", () => {
    const seen = (...widgets: PageWidget[]) =>
      filterFormats(widgets, filter, (table, column) =>
        table === "bills" ? null : columns[`${table}.${column}`],
      ).least;
    expect(seen(widget("stays", "fee"), widget("bills", "total"))).toEqual(usd);
    expect(seen(widget("bills", "total"))).toBeUndefined();
  });

  test("a plain number when its columns are kept in different ways, or it fills a parameter", () => {
    expect(of(widget("stays", "fee"), widget("bills", "total"))).toBeUndefined();
    expect(of(widget("stays", "fee"), widget("stays", "nights"))).toBeUndefined();
    const query = {
      ...widget("stays", "fee"),
      data: {
        rows: { source: { query: "q" }, filters: [{ filter: "least", parameter: "least" }] },
      },
    } as unknown as PageWidget;
    expect(of(query)).toBeUndefined();
    expect(of(widget("stays", "fee"), query)).toBeUndefined();
  });
});
