import { describe, expect, test } from "vitest";
import { resolveFilters } from "./filters.js";

describe("a page's filters by name", () => {
  test("a filter named constructor takes its default when it is not sent, like any other", () => {
    const filters = [
      { name: "constructor", type: "text" as const, default: "Fernhill" },
      { name: "toString", type: "number" as const },
    ];
    expect(resolveFilters(filters, undefined)).toEqual({ constructor: "Fernhill" });
    expect(resolveFilters(filters, {})).toEqual({ constructor: "Fernhill" });
    expect(resolveFilters(filters, { constructor: "Oak", toString: 3 })).toEqual({
      constructor: "Oak",
      toString: 3,
    });
  });

  test("a name the page has no filter for is still refused", () => {
    expect(() => resolveFilters([{ name: "when", type: "text" }], { constructor: "x" })).toThrow(
      "The filters are not valid.",
    );
  });
});
