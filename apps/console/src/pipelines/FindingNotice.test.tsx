// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { TEXT_LINK } from "../router.tsx";
import { FindingLink, FindingNotice } from "./ExtractEditor.tsx";
import type { SourceFindingMark } from "./model.ts";
import { type SourceFinding, SourceFindings } from "./SourcePage.tsx";

afterEach(cleanup);

const finding: SourceFindingMark = {
  id: "f1",
  source: "vetsupply",
  table: "product",
  extract: "vetsupply/products",
  is: "extract",
  headline: "vetsupply changed, and it breaks vetsupply/products.",
  text: "vetsupply changed, and it breaks vetsupply/products.",
};
const more = (
  <>
    <FindingLink to="/w/models/vetsupply/products">Open vetsupply/products</FindingLink>
    <FindingLink to="/w/models/vetsupply/stock_prices">Open vetsupply/stock_prices</FindingLink>
  </>
);

/** Every link in the notice, and the rows they sit in (#651). */
const links = () => {
  const all = screen.getAllByRole("link");
  return { all, rows: new Set(all.map((one) => one.parentElement)) };
};

describe("FindingNotice (#651)", () => {
  test("the table's link and the ones given join one row, drawn alike as text links", () => {
    render(<FindingNotice finding={finding} link="/w" more={more} />);
    const { all, rows } = links();
    expect(all.map((one) => one.textContent)).toEqual([
      "Open vetsupply.product",
      "Open vetsupply/products",
      "Open vetsupply/stock_prices",
    ]);
    expect(rows.size).toBe(1);
    const [row] = rows;
    expect(row?.hasAttribute("data-finding-links")).toBe(true);
    expect(row?.className).toContain("flex-wrap");
    for (const one of all) {
      for (const name of TEXT_LINK.split(" ")) expect(one.classList).toContain(name);
    }
  });

  test("on the table itself, only the ones given, in the same row", () => {
    render(<FindingNotice finding={finding} link="/w" here more={more} />);
    const { all, rows } = links();
    expect(all.map((one) => one.textContent)).toEqual([
      "Open vetsupply/products",
      "Open vetsupply/stock_prices",
    ]);
    expect(rows.size).toBe(1);
  });

  test("where nothing is given (the graph, the editors), the table's link alone, as a text link", () => {
    render(<FindingNotice finding={finding} link="/w" />);
    const link = screen.getByRole("link", { name: "Open vetsupply.product" });
    expect(link.getAttribute("href")).toBe("/w/sources/vetsupply?item=product");
    expect(link.parentElement?.hasAttribute("data-finding-links")).toBe(true);
    expect(link.classList).toContain("underline");
  });

  test("on the table itself with nothing given, no empty row", () => {
    const { container } = render(<FindingNotice finding={finding} link="/w" here />);
    expect(container.querySelector("[data-finding-links]")).toBeNull();
  });
});

const said: SourceFinding = {
  id: "f1",
  extract: "vetsupply/products",
  source: "vetsupply",
  table: "product",
  foundAt: "2026-12-08T13:55:00Z",
  changes: [],
  breaks: [{ model: "vetsupply/stock_prices", error: "operator does not exist: text * integer" }],
  unchecked: [],
  words: {
    headline: "vetsupply changed, and it breaks vetsupply/products.",
    changes: [],
    consequence: "",
    action: "",
    text: "vetsupply changed, and it breaks vetsupply/products.",
  },
};

describe("SourceFindings (#651)", () => {
  test("the source page's warning: every link in one row, each a text link", () => {
    render(<SourceFindings findings={[said]} link="/w" chosen="price_change" />);
    const row = document.querySelector("[data-finding-links]") as HTMLElement;
    const names = within(row)
      .getAllByRole("link")
      .map((one) => one.textContent);
    expect(names).toEqual([
      "Open vetsupply.product",
      "Open vetsupply/products",
      "Open vetsupply/stock_prices",
    ]);
    for (const one of within(row).getAllByRole("link"))
      expect(one.classList).toContain("underline");
  });

  test("on a phone, asking for the whole takes the keyboard to its first link", () => {
    render(<SourceFindings findings={[said]} link="/w" chosen="price_change" />);
    fireEvent.click(screen.getByRole("button", { name: "What it breaks, and what to do" }));
    expect(document.activeElement?.textContent).toBe("Open vetsupply.product");
  });
});
