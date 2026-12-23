// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { type TabItem, Tabs } from "./Tabs.tsx";

afterEach(cleanup);

const tabs = (answer: Partial<TabItem>, count: number | null): TabItem[] => [
  { id: "rows", label: "Rows", content: null, noteRoom: 22, ...answer },
  { id: "columns", label: "Columns", content: null, count },
];
/** The boxes that a tab holds after its label, with the room each keeps. */
const kept = (name: RegExp) =>
  [...screen.getByRole("tab", { name }).children].map((one) => [
    (one as HTMLElement).style.minWidth || one.className.match(/min-w-\[(\w+)\]/)?.[1],
    one.textContent,
  ]);

test("a tab keeps the room of a note and a count that come later, and says nothing before", () => {
  const view = render(<Tabs label="Result" tabs={tabs({}, null)} />);
  expect(kept(/^Rows$/)).toEqual([["22ch", ""]]);
  expect(kept(/^Columns$/)).toEqual([["2ch", ""]]);
  view.rerender(<Tabs label="Result" tabs={tabs({ note: "3 rows · 22 ms" }, 4)} />);
  expect(kept(/^Rows ?, 3 rows · 22 ms$/)).toEqual([["22ch", ", 3 rows · 22 ms"]]);
  expect(kept(/^Columns ?, 4$/)).toEqual([["2ch", ", 4"]]);
});
