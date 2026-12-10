// @vitest-environment happy-dom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { answer, show } from "../testing.tsx";
import { InPlaceText } from "./InPlaceText.tsx";
import { TakeOverBar } from "./ReadOnlyBar.tsx";

afterEach(cleanup);

test("the thin bar says who owns it, and Take over… asks in three lines before it takes it", async () => {
  const taken: string[] = [];
  show(
    <TakeOverBar noun="flow" name="billing/sync" how="code" onTakeOver={() => taken.push("yes")} />,
  );
  expect(screen.getByRole("note").textContent).toContain(
    "Read-only. The repository owns this flow; change it there, or take it over to change it here.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Take over…" }));
  const said = await answer("Take over");
  expect(said).toContain("Take over billing/sync?");
  expect(said).toContain("You can change it here. Your changes are a draft until you deploy.");
  expect(said).toContain("volvel pull");
  await waitFor(() => expect(taken).toEqual(["yes"]));
});

test("without a way to take it over, the bar says only where it is changed", () => {
  show(<TakeOverBar noun="query" name="sales" how="code" />);
  expect(screen.getByRole("note").textContent).toBe(
    "Read-only. The repository owns this query; change it there.",
  );
  expect(screen.queryByRole("button")).toBeNull();
});

test("text in place: Enter keeps it, Esc puts it back, and empty says what to write", () => {
  const saved: string[] = [];
  show(
    <InPlaceText
      value=""
      label="What this table holds"
      empty="Say what this table holds"
      onSave={(next) => saved.push(next)}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "What this table holds: Say what this table holds" }),
  );
  const field = screen.getByRole("textbox", { name: "What this table holds" });
  fireEvent.change(field, { target: { value: "Sales by day." } });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(saved).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /^What this table holds/ }));
  const again = screen.getByRole("textbox", { name: "What this table holds" });
  fireEvent.change(again, { target: { value: "Sales by day." } });
  fireEvent.keyDown(again, { key: "Enter" });
  expect(saved).toEqual(["Sales by day."]);
});

test("text in place that may not be changed is plain text, and nothing when empty", () => {
  const { container } = show(
    <InPlaceText
      value=""
      label="What this table holds"
      empty="Say it"
      onSave={() => {}}
      readOnly
    />,
  );
  expect(container.textContent).toBe("");
  cleanup();
  show(
    <InPlaceText
      value="Sales."
      label="What this table holds"
      empty="Say it"
      onSave={() => {}}
      readOnly
    />,
  );
  expect(screen.getByText("Sales.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
