// @vitest-environment happy-dom

// A download of a table reads the rows that are not on the page yet. When one of those reads fails,
// the widget says so, because no file comes (#1224).

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Frame } from "./Frame.tsx";
import type { WireData } from "./types.ts";

const files: string[] = [];
beforeEach(() => {
  files.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    files.push(this.download);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rows: WireData = {
  shape: "rows",
  columns: [{ name: "pet", label: "Pet", type: "text" }],
  rows: [{ pet: "Rex" }],
  next: "after-rex",
};
const widget = { id: "w", type: "core/table", title: "Pets", at: { x: 0, y: 0, w: 6, h: 6 } };

const drawn = (all: () => Promise<Record<string, WireData> | undefined>) =>
  render(
    <Frame
      widget={widget}
      definition={{ type: "core/table", layout: {} } as never}
      reading={{
        state: { status: "ready" },
        data: {},
        stale: false,
        more: undefined,
        retry: () => {},
        all,
        readAfter: async () => undefined,
        read: { rows },
      }}
      selected={false}
      building={false}
      onRename={undefined}
      tabbable={false}
    >
      <p>the table</p>
    </Frame>,
  );
const choose = async (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Download Pets" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
};

test.each([
  ["Download as CSV", "csv"],
  ["Download as a spreadsheet", "xlsx"],
])("%s says that it failed, and Try again gives the same file", async (label, kind) => {
  const all = vi
    .fn(async (): Promise<Record<string, WireData> | undefined> => ({ rows }))
    .mockRejectedValueOnce(new Error("The server could not be reached."));
  drawn(all);
  await choose(label);
  const said = await screen.findByText(/The file was not downloaded/);
  expect(said.textContent).toContain("The server could not be reached.");
  expect(screen.getByText("the table")).toBeTruthy();
  expect(files).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(files).toEqual([expect.stringMatching(new RegExp(`\\.${kind}$`))]));
  expect(screen.queryByText(/not downloaded/)).toBeNull();
});
