// @vitest-environment happy-dom

// A summary of more groups than one read gives says that some are missing, and a download of a
// summary has the names the screen has.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Frame, resultOf } from "./Frame.tsx";
import type { WireData } from "./types.ts";

afterEach(cleanup);

const CLINIC = "0f6b6d2e-4a8e-4d0c-9a51-0c5e8f1d2a3b";
const summary: WireData = {
  shape: "summary",
  breakdowns: ["clinic"],
  values: ["n"],
  columns: [
    { name: "clinic", label: "Clinic", type: "reference" },
    { name: "n", label: "Visits", type: "integer" },
  ],
  rows: [{ clinic: CLINIC, n: 4 }],
  names: { clinic: { [CLINIC]: "Riverside" } },
};
const widget = { id: "w", type: "core/chart", title: "Visits", at: { x: 0, y: 0, w: 6, h: 6 } };

const drawn = (read: WireData) =>
  render(
    <Frame
      widget={widget}
      definition={{ type: "core/chart", layout: {} } as never}
      reading={{
        state: { status: "ready" },
        data: {},
        stale: false,
        ofAnother: false,
        more: undefined,
        retry: () => {},
        all: async () => undefined,
        readAfter: async () => undefined,
        read: { rows: read },
      }}
      selected={false}
      building={false}
      onRename={undefined}
      tabbable={false}
    >
      <p>the chart</p>
    </Frame>,
  );

test("groups that are left out are said, beside those that are drawn", () => {
  drawn({ ...summary, cut: true });
  expect(
    screen.getByText("There are too many groups to show them all. Some are left out."),
  ).toBeTruthy();
  expect(screen.getByText("the chart")).toBeTruthy();
});

test("a summary with all its groups says nothing", () => {
  drawn(summary);
  expect(screen.queryByText(/left out/)).toBeNull();
});

test("the download of a chart by a reference holds names, as the chart shows them", () => {
  expect(resultOf({ rows: summary }, widget)?.rows).toEqual([["Riverside", 4]]);
});
