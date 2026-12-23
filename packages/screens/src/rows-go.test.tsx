// @vitest-environment happy-dom

// Rows that were read stay on the page when a refresh fails for a moment, and go when the server
// says that the person is not signed in, or that there is no such thing.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
import { afterEach, expect, test, vi } from "vitest";
import { signInWatch } from "./signIn.ts";
import type { PageDataClient, WireData } from "./types.ts";
import { useWidgetData } from "./useWidgetData.ts";

afterEach(cleanup);

const columns = [{ name: "number", type: "text", label: "Number" }];
const ROWS = { shape: "rows", columns, rows: [{ number: "INV-A" }], next: "more" };
const widget = (type: string, config: Record<string, unknown> = {}, input = "rows") =>
  ({
    id: "w",
    type,
    at: { x: 0, y: 0, w: 12, h: 4 },
    data: { [input]: { source: { visual: { table: "invoices" } } } },
    config,
  }) as unknown as PageWidget;

const NO_VALUES = {};
const refused = (status?: number) => Object.assign(new Error("Server words."), { status });

function reading(of: PageWidget, first: unknown, guest = false) {
  const read = vi.fn().mockResolvedValueOnce({ inputs: first });
  const client = { read } as unknown as PageDataClient;
  const hook = renderHook(
    ({ refreshKey }) =>
      useWidgetData({
        widget: of,
        client,
        reads: true,
        filterValues: NO_VALUES,
        emptyMessage: "None.",
        refreshKey,
        guest,
      }),
    { initialProps: { refreshKey: 0 } },
  );
  return { ...hook, read };
}

test.each([
  ["core/table", 401, "forbidden", "You are not signed in any more. Sign in again to see this."],
  ["core/table", 404, "failed", "This is no longer here, or you may not see it."],
  ["x/load", 401, "forbidden", "You are not signed in any more. Sign in again to see this."],
  ["x/load", 404, "failed", "This is no longer here, or you may not see it."],
])("%s: a refresh that answers %i drops the rows", async (type, status, state, message) => {
  const { result, rerender, read } = reading(widget(type), { rows: ROWS });
  await waitFor(() => expect(result.current.read?.rows).toBeTruthy());
  read.mockRejectedValueOnce(refused(status));
  rerender({ refreshKey: 1 });
  await waitFor(() => expect(result.current.state).toEqual({ status: state, message }));
  expect(result.current.read).toBeUndefined();
});

test.each([[500], [429], [undefined]])(
  "a refresh that fails with %s keeps the rows",
  async (status) => {
    const { result, rerender, read } = reading(widget("core/table"), { rows: ROWS });
    await waitFor(() => expect(result.current.read?.rows).toBeTruthy());
    read.mockRejectedValueOnce(refused(status));
    rerender({ refreshKey: 1 });
    await waitFor(() => expect(result.current.state.status).toBe("failed"));
    expect(result.current.read?.rows).toMatchObject({ rows: [{ number: "INV-A" }] });
  },
);

test("someone who never signed in is asked to sign in, and is not told that anything ended", async () => {
  const { result, rerender, read } = reading(widget("core/table"), { rows: ROWS }, true);
  await waitFor(() => expect(result.current.read?.rows).toBeTruthy());
  read.mockRejectedValueOnce(refused(401));
  rerender({ refreshKey: 1 });
  await waitFor(() =>
    expect(result.current.state).toEqual({ status: "forbidden", message: "Sign in to see this." }),
  );
});

test.each([[401], [404]])(
  "a form that makes a record stays under a %i, for what is typed in it",
  async (status) => {
    const { result, rerender, read } = reading(widget("core/form", { mode: "create" }, "record"), {
      record: { shape: "record", columns, record: null } as unknown as WireData,
    });
    await waitFor(() => expect(result.current.read?.record).toBeTruthy());
    read.mockRejectedValueOnce(refused(status));
    rerender({ refreshKey: 1 });
    await waitFor(() => expect(result.current.gone).toBeTruthy());
    expect(result.current.read?.record).toMatchObject({ columns, record: null });
  },
);

test("a refusal asks once who is signed in, and is an ended sign-in only when nobody is", async () => {
  const onEnded = vi.fn();
  const isSignedIn = vi.fn(async () => false);
  const status = signInWatch({ signedIn: true, isSignedIn, onEnded });
  await act(async () => {
    expect(await Promise.all([status(404), status(404), status(403)])).toEqual([401, 401, 401]);
  });
  expect(isSignedIn).toHaveBeenCalledTimes(1);
  expect(onEnded).toHaveBeenCalled();
  // A widget whose answer comes later does not ask again.
  expect(await status(404)).toBe(401);
  expect(isSignedIn).toHaveBeenCalledTimes(1);
  expect(await status(500)).toBe(500);
});

test.each([
  ["still signed in", true, async () => true],
  ["a guest", false, async () => false],
  ["not known, with no network", true, async () => Promise.reject(new Error("Offline."))],
])("a refusal stays as it came: %s", async (_name, signedIn, isSignedIn) => {
  const onEnded = vi.fn();
  expect(await signInWatch({ signedIn, isSignedIn, onEnded })(404)).toBe(404);
  expect(onEnded).not.toHaveBeenCalled();
});

test.each([
  [401, undefined],
  [404, undefined],
  [500, { rows: { rows: [{ number: "INV-A" }] } }],
])(
  "the next page of rows answers %i: what was read before it goes or stays as on a refresh",
  async (status, left) => {
    const { result, read } = reading(widget("core/table"), { rows: ROWS });
    await waitFor(() => expect(result.current.read?.rows).toBeTruthy());
    read.mockRejectedValueOnce(refused(status));
    await act(async () => (result.current.data.rows as { more?: () => void }).more?.());
    expect(read).toHaveBeenCalledTimes(2);
    if (left) expect(result.current.read).toMatchObject(left);
    else expect(result.current.read).toBeUndefined();
  },
);

test("while the person is still signed in, one answer serves every widget of a page, and a later refresh asks again", async () => {
  vi.useFakeTimers();
  try {
    const isSignedIn = vi.fn(async () => true);
    const status = signInWatch({ signedIn: true, isSignedIn, onEnded: vi.fn() });
    expect(await status(404)).toBe(404);
    vi.advanceTimersByTime(3_000);
    expect(await status(404)).toBe(404);
    expect(isSignedIn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    await status(404);
    expect(isSignedIn).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
