import { describe, expect, test } from "vitest";
import {
  columnFiltersFromSearch,
  filtersFromSearch,
  searchWithColumnFilters,
  searchWithFilters,
} from "./filterAddress.ts";
import { valueFor } from "./filters.ts";

describe("a page's filters in its address", () => {
  test("each filter is one parameter, its value as JSON", () => {
    const search = searchWithFilters("", {
      q: "ada lovelace",
      clinic: "Hill & Top",
      min: 5,
      range: { from: "2026-01-01", to: "2026-01-31" },
      any: null,
    });
    expect(filtersFromSearch(search)).toEqual({
      q: "ada lovelace",
      clinic: "Hill & Top",
      min: 5,
      range: { from: "2026-01-01", to: "2026-01-31" },
      any: null,
    });
    expect(new URLSearchParams(search).get("f.q")).toBe('"ada lovelace"');
  });

  test("what is not set is not in the address, and other parameters stay as they are", () => {
    expect(searchWithFilters("?sheet=detail&record=a&f.old=1", { q: "x", gone: undefined })).toBe(
      "?sheet=detail&record=a&f.q=%22x%22",
    );
    expect(searchWithFilters("?f.q=%22x%22", {})).toBe("");
  });

  test("only the page's own filters are read, and what is not JSON is left out", () => {
    const search = "?f.q=%22x%22&f.other=1&f.bad=%7Bnot&f.=1&sheet=a";
    expect(filtersFromSearch(search)).toEqual({ q: "x", other: 1 });
    expect(filtersFromSearch(search, ["q", "bad"])).toEqual({ q: "x" });
  });

  test("a value written is the value read back", () => {
    const values = { a: [1, 2], b: "with space/and?marks=&", c: false };
    expect(filtersFromSearch(searchWithFilters("", values))).toEqual(values);
  });
});

describe("names in an address are read as names like any other", () => {
  const filter = encodeURIComponent(
    JSON.stringify([{ column: "client", op: "contains", value: "a" }]),
  );

  test("a link with cf.__proto__ or f.__proto__ is read, and changes nothing else", () => {
    const columns = columnFiltersFromSearch(`?cf.__proto__=${filter}&cf.table=${filter}`);
    expect(Object.keys(columns)).toEqual(["__proto__", "table"]);
    expect(Object.getPrototypeOf(columns)).toBe(null);
    expect(columns.table).toEqual([{ column: "client", op: "contains", value: "a" }]);
    const values = filtersFromSearch('?f.__proto__={"a":1}&f.q="x"');
    expect(Object.keys(values)).toEqual(["__proto__", "q"]);
    expect((values as { a?: unknown }).a).toBeUndefined();
  });

  test("a widget whose id is constructor has only the filters set for it", () => {
    expect(columnFiltersFromSearch("?cf.other=x").constructor).toBeUndefined();
    const search = searchWithColumnFilters("", "constructor", [
      { column: "client", op: "contains", value: "a" },
    ]);
    expect(columnFiltersFromSearch(search).constructor).toEqual([
      { column: "client", op: "contains", value: "a" },
    ]);
  });

  test("a filter named constructor that is not set has its default", () => {
    expect(valueFor({ name: "constructor", default: "all" }, {})).toBe("all");
    expect(valueFor({ name: "constructor" }, {})).toBeUndefined();
    expect(valueFor({ name: "constructor" }, { constructor: "set" })).toBe("set");
  });
});
