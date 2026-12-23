// @vitest-environment happy-dom

// The pages of rows after the first one: when one does not come, or is not rows, the reader is
// told. A file with a part of the rows would be read as all of them.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { PageDataClient, WireData } from "./types.ts";
import { useWidgetData } from "./useWidgetData.ts";

afterEach(cleanup);

const first = { shape: "rows", columns: [], rows: [{ n: 1 }], names: {}, next: "2" } as WireData;
const widget = { id: "t", type: "core/table", at: { x: 0, y: 0, w: 6, h: 6 }, data: {} } as never;
type Answer = { inputs: Record<string, WireData> };

/** A widget whose first page is read, and whose later pages are what `later` gives. */
const reading = async (later: () => Promise<Answer>) => {
  const client: PageDataClient = {
    read: async (_widget, _filters, options) =>
      options?.cursor ? later() : { inputs: { rows: first } },
  };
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
  const more = () => act(() => (result.current.data.rows as { more?: () => void }).more?.());
  return { result, more };
};
const dropped = () => Promise.reject(new TypeError("Failed to fetch"));
const NO_ROWS = "The next rows did not come. Reload the page and try again.";
const NO_SERVER = "The server could not be reached. Check your connection and try again.";

test.each([
  ["is not rows", { rows: { shape: "record", record: null, columns: [] } as unknown as WireData }],
  ["does not have the rows", {}],
])(
  "a later page that %s fails the download, and is said under the table",
  async (_what, inputs) => {
    const { result, more } = await reading(async () => ({ inputs }) as Answer);
    await expect(result.current.all()).rejects.toThrow(NO_ROWS);
    more();
    await waitFor(() =>
      expect(result.current.more?.error).toBe(`More could not be loaded. ${NO_ROWS}`),
    );
    expect(result.current.data.rows).toMatchObject({ rows: [{ n: 1 }] });
  },
);

test("a dropped connection is said in plain words, in a download and under the table", async () => {
  const { result, more } = await reading(dropped);
  await expect(result.current.all()).rejects.toThrow(NO_SERVER);
  more();
  await waitFor(() =>
    expect(result.current.more?.error).toBe(`More could not be loaded. ${NO_SERVER}`),
  );
});

test("a dropped connection at the first read is said in the same words", async () => {
  const client: PageDataClient = { read: dropped };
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
  await waitFor(() =>
    expect(result.current.state).toEqual({ status: "failed", message: NO_SERVER }),
  );
});

test("what the server says of a refusal stays as it is", async () => {
  const { result } = await reading(() => Promise.reject(new Error("Too many rows are asked.")));
  await expect(result.current.all()).rejects.toThrow("Too many rows are asked.");
});
