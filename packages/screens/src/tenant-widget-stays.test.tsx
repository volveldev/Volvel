// @vitest-environment happy-dom

// A widget of the tenant's own is mounted once, whatever becomes of its reads (#1274): what a person typed
// or opened in it is in its frame, and is gone when the frame is made again.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
import { defineWidget, type WidgetViewProps } from "@volvel/widgets";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setFrameSource } from "./frameSource.ts";
import { PageView } from "./PageView.tsx";
import { workspaceViews } from "./TenantWidgetHost.tsx";
import { type PageDataClient, type ViewRegistry, viewRegistry, type WireData } from "./types.ts";

const definition = defineWidget({
  type: "x/notes",
  version: "1.0.0",
  title: "Notes",
  description: "Test",
  category: "records",
  icon: "table",
  surfaces: ["app"],
  data: { rows: { shape: "rows" } },
  config: { type: "object", properties: {}, additionalProperties: false },
  events: {},
  layout: { min: { w: 1, h: 1 }, default: { w: 6, h: 4 }, phone: "stack" },
});
const rows = (...names: string[]): WireData => ({
  shape: "rows",
  columns: [{ name: "name", type: "text", label: "Name" }],
  rows: names.map((name) => ({ id: name, name })),
});
const widget: PageWidget = {
  id: "w",
  type: "x/notes",
  at: { x: 0, y: 0, w: 6, h: 4 },
  data: { rows: { source: { visual: { table: "notes" } } } },
} as unknown as PageWidget;

const mounts = vi.fn();
const unmounts = vi.fn();
function Notes({ data, state }: WidgetViewProps & { state?: { status: string } }) {
  useEffect(() => {
    mounts();
    return unmounts;
  }, []);
  const read = data.rows?.shape === "rows" ? data.rows.rows.length : "no";
  return (
    <>
      <input aria-label="Draft" />
      <p data-testid="told">{`${state?.status}, ${read} rows`}</p>
    </>
  );
}

beforeEach(() => {
  mounts.mockClear();
  unmounts.mockClear();
  setFrameSource({ origin: "https://apps.test", slug: "acme" });
});
afterEach(() => {
  cleanup();
  setFrameSource(null);
});

/** The page, with reads that are answered by hand, in the order they were asked. */
function show(registry: ViewRegistry) {
  const asked: { answer(wire: WireData): void; fail(error: Error): void }[] = [];
  const client = {
    read: vi.fn(
      () =>
        new Promise((resolve, reject) =>
          asked.push({ answer: (wire) => resolve({ inputs: { rows: wire } }), fail: reject }),
        ),
    ),
  } as unknown as PageDataClient;
  const page = (refreshKey: number) => (
    <PageView
      widgets={[widget]}
      filters={[]}
      registry={registry}
      client={client}
      filterValues={{}}
      onFilterValues={() => {}}
      refreshKey={refreshKey}
    />
  );
  const { rerender } = render(page(0));
  const settle = async (does: (last: (typeof asked)[number]) => void) => {
    const last = asked.at(-1);
    if (!last) throw new Error("nothing was read");
    await act(async () => does(last));
  };
  return { asked, settle, refresh: (key: number) => rerender(page(key)) };
}

/** The widget drawn by a view of this file, with what it is told and what a person typed in it. */
function notes() {
  const shown = show(
    viewRegistry({ definitions: [definition], views: { "x/notes": Notes as never } }),
  );
  return {
    ...shown,
    says: (words: string) =>
      waitFor(() => expect(screen.getByTestId("told").textContent).toBe(words)),
    draft: () => screen.getByLabelText("Draft") as HTMLInputElement,
    mountedOnce: () => {
      expect(mounts).toHaveBeenCalledTimes(1);
      expect(unmounts).not.toHaveBeenCalled();
    },
  };
}
const away = () => new Error("The database is away.");
const refused = () => Object.assign(new Error("No."), { status: 403 });

test("a tenant's widget is mounted once through its first read, a failed refresh and the next good one, and keeps its rows while a read fails", async () => {
  const { asked, settle, refresh, says, draft, mountedOnce } = notes();
  await says("loading, no rows");
  fireEvent.change(draft(), { target: { value: "typed" } });

  await settle((read) => read.answer(rows("a")));
  await says("ready, 1 rows");
  expect(draft().value).toBe("typed");

  refresh(1);
  await settle((read) => read.fail(away()));
  await says("failed, 1 rows");
  expect(draft().value).toBe("typed");

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(asked).toHaveLength(3);
  await settle((read) => read.answer(rows()));
  await says("empty, 0 rows");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(draft().value).toBe("typed");
  mountedOnce();
});

test("a tenant's widget whose read is refused stays mounted and has no rows, also when the next read fails", async () => {
  const { settle, refresh, says, draft, mountedOnce } = notes();
  await settle((read) => read.answer(rows("a")));
  await says("ready, 1 rows");
  fireEvent.change(draft(), { target: { value: "typed" } });

  refresh(1);
  await settle((read) => read.fail(refused()));
  await says("forbidden, no rows");

  refresh(2);
  await says("loading, no rows");
  await settle((read) => read.fail(away()));
  await says("failed, no rows");

  refresh(3);
  await settle((read) => read.answer(rows("a", "b")));
  await says("ready, 2 rows");
  expect(draft().value).toBe("typed");
  mountedOnce();
});

test("its frame is the same one, not a new page", async () => {
  const views = workspaceViews(viewRegistry({ definitions: [], views: {} }), [
    { type: "x/notes", current: "1.0.0", versions: [{ version: "1.0.0", definition }] },
  ]);
  const { settle, refresh } = show(views);
  const first = document.querySelector("iframe");
  expect(first).not.toBeNull();
  await settle((read) => read.answer(rows("a")));
  expect(document.querySelector("iframe")).toBe(first);
  refresh(1);
  await settle((read) => read.fail(new Error("The database is away.")));
  await screen.findByRole("button", { name: "Try again" });
  expect(document.querySelector("iframe")).toBe(first);
  refresh(2);
  await settle((read) => read.fail(refused()));
  await screen.findByRole("button", { name: "Try again" });
  expect(document.querySelector("iframe")).toBe(first);
  refresh(3);
  await settle((read) => read.answer(rows("a", "b")));
  expect(document.querySelector("iframe")).toBe(first);
});
