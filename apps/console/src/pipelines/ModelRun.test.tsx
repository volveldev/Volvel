// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api.ts";
import { HeldSinceCopy } from "../kit/pipelines.tsx";
import { RunMenu } from "./ModelRun.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The Run menu of `sales/log`, open. */
function open(full: boolean | "adds" = false) {
  vi.spyOn(api, "post").mockResolvedValue({
    plan: { models: [{ path: "sales/log", rowsReplaced: 1204 }] },
  });
  render(<RunMenu root="/r" link="/w" path="sales/log" deployed drafted={false} may full={full} />);
  fireEvent.click(screen.getByRole("button", { name: "Run sales/log" }));
}

test("a model held in a copy is told to use a choice that its Run menu has (#1182)", async () => {
  const { container } = render(<HeldSinceCopy />);
  const named = [...container.querySelectorAll("strong")].map((one) => one.textContent);
  expect(named).toEqual(["Run a full refresh…", "Run", "Run this model"]);
  open("adds");
  for (const name of ["Run a full refresh…", "Run this model"])
    expect(await screen.findByRole("menuitem", { name: new RegExp(name) })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: /Run a full refresh/ }));
  // What such a model loses by it is said before it starts, and the safe answer has the focus.
  const text = (await screen.findByRole("dialog")).textContent ?? "";
  expect(text).toContain("The table of sales/log has 1,204 rows now.");
  expect(text).toContain("no longer gives are deleted, and you cannot get them back.");
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Cancel"));
});

test("a model that writes its whole table each time is not offered one", async () => {
  open();
  await screen.findByRole("menuitem", { name: /Run this model/ });
  expect(screen.queryByRole("menuitem", { name: /full refresh/ })).toBeNull();
});
