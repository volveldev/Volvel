// @vitest-environment happy-dom

// Rows that come a page at a time keep which of their long numbers were rounded (#1160): what is
// said of a row on the second page is about that row, and not the one in its place on the first.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { PageDataClient, WireData } from "./types.ts";
import { useWidgetData } from "./useWidgetData.ts";

afterEach(cleanup);

const LONG = "1234567890123456789";
const numbers = [{ path: "/id", number: LONG }];
const plain = { extra: { id: 1 } };
const long = { extra: { id: Number(LONG) } };
const page = (over: object) =>
  ({ shape: "rows", columns: [], rows: [], names: {}, ...over }) as WireData;

const client: PageDataClient = {
  read: async (_widget, _filters, options) => ({
    inputs: {
      rows: options?.cursor
        ? page({ rows: [plain, long], roundedNumbers: [{ row: 1, column: "extra", numbers }] })
        : page({
            rows: [long, plain],
            roundedNumbers: [{ row: 0, column: "extra", numbers }],
            next: "second",
          }),
    },
  }),
};
const both = [
  { row: 0, column: "extra", numbers },
  { row: 3, column: "extra", numbers },
];

test("two pages shown together, and a download of both, each name their own rows", async () => {
  const widget = {
    id: "t",
    type: "core/table",
    at: { x: 0, y: 0, w: 6, h: 6 },
    data: {},
  } as never;
  const { result } = renderHook(() =>
    useWidgetData({
      client,
      widget,
      reads: true,
      filterValues: {},
      refreshKey: 0,
      emptyMessage: "",
    }),
  );
  await waitFor(() => expect(result.current.data.rows).toMatchObject({ shape: "rows" }));
  const all = await result.current.all();
  expect(all?.rows).toMatchObject({ roundedNumbers: both });
  const shown = result.current.data.rows as { more?: () => void };
  act(() => shown.more?.());
  await waitFor(() => expect(result.current.data.rows).toMatchObject({ roundedNumbers: both }));
});
