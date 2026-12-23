// @vitest-environment happy-dom

import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import type { InterfaceBody } from "@volvel/manifest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { InterfaceBuilder } from "./screens/builder/AppBuilder.tsx";
import { useReadOnly } from "./screens/builder/ReadOnly.tsx";
import { show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
type Answer = [number, unknown];
let stored: InterfaceBody;
let routes: Record<string, () => Answer | Promise<Answer>>;
let puts: number;
let asked: string[];

const failed: Answer = [503, { status: 503, detail: "Not now." }];
const mine = (): Answer => [200, { mayAuthor: true, authorBlockedBy: null }];
const listed = (): Answer => [
  200,
  { items: [{ path: "sales", title: "Sales", deployed: false, draft: true, app: "sales" }] },
];

beforeEach(() => {
  puts = 0;
  asked = [];
  stored = {
    title: "Sales",
    pages: [
      {
        id: "money",
        title: "Money",
        widgets: [
          {
            id: "note",
            type: "core/text",
            title: "Note",
            at: { x: 0, y: 0, w: 6, h: 3 },
            config: { text: "Note" },
          },
        ],
      },
    ],
  } as InterfaceBody;
  routes = {
    [`${api}/drafts/sales`]: () => [200, { revision: 1, body: stored }],
    [`${api}/interfaces`]: listed,
    [`${api}/summary`]: mine,
    [`${api}/drafts`]: () => [200, { items: [{ path: "sales" }] }],
    [`${api}/apps`]: () => [200, { items: [] }],
    [`${api}/queries/schema`]: () => [200, { tables: [], functions: [], maySql: false }],
    [`${api}/queries`]: () => [200, { items: [] }],
    [`${api}/widget-data`]: () => [200, { inputs: {} }],
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const path = address.split("?")[0] as string;
    asked.push(path);
    if (init.method === "PUT" && path === `${api}/drafts/sales`) {
      puts += 1;
      stored = JSON.parse(init.body as string).body;
      return Response.json({ revision: 1 + puts, body: stored });
    }
    const [status, reply] = (await routes[path]?.()) ?? [404, { detail: "No mock" }];
    return Response.json(reply, { status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The first read fails; the ones after it wait until the test lets them go with an answer. */
const failsFirst = (path: string) => {
  let first = true;
  const waiting: ((answer: Answer) => void)[] = [];
  routes[path] = () => {
    if (!first) return new Promise<Answer>((done) => waiting.push(done));
    first = false;
    return failed;
  };
  return waiting;
};

test.each([
  ["what the person may do", `${api}/summary`, mine],
  ["the list of apps", `${api}/interfaces`, listed],
])(
  "when %s could not be read at first, a save leaves the open menu as it is",
  async (_, path, answer) => {
    const waiting = failsFirst(path);
    show(<InterfaceBuilder root={root} link="/t/t1/workspaces/w1" path="sales" />);
    fireEvent.click(await screen.findByRole("button", { name: "Rename the app" }));
    const field = screen.getByLabelText("Name of the app");
    fireEvent.change(field, { target: { value: "Sales of the year" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", { name: "Note" }));
    fireEvent.click(await screen.findByRole("button", { name: "More about Note" }));
    const item = await screen.findByRole("menuitem", { name: /^Duplicate/ });
    await waitFor(() => expect(puts).toBe(1), { timeout: 6000 });
    // Asked again after the save, with no answer yet: the menu is the same one.
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(item.isConnected).toBe(true);
    await act(async () => {
      for (const go of waiting) go(answer());
    });
    expect(item.isConnected).toBe(true);
  },
  20_000,
);

test("a right that was taken away makes it read only when the new answer says so", async () => {
  const waiting = failsFirst(`${api}/summary`);
  show(<InterfaceBuilder root={root} link="/t/t1/workspaces/w1" path="sales" />);
  fireEvent.click(await screen.findByRole("button", { name: "Rename the app" }));
  const field = screen.getByLabelText("Name of the app");
  fireEvent.change(field, { target: { value: "Sales of the year" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(waiting.length).toBeGreaterThan(0), { timeout: 6000 });
  expect(screen.queryByText(/^Read only/)).toBeNull();
  await act(async () => {
    for (const go of waiting) go([200, { mayAuthor: false, authorBlockedBy: "permission" }]);
  });
  expect(await screen.findByText(/^Read only: you may look at this/)).toBeTruthy();
}, 20_000);

test("another workspace is asked, and what was known of the last one does not count", async () => {
  const other = "/tenants/t1/workspaces/w2";
  let go: (answer: Answer) => void = () => {};
  routes[`/api/v1${other}/summary`] = () =>
    new Promise<Answer>((done) => {
      go = done;
    });
  const { result, rerender } = renderHook(({ of }) => useReadOnly(of), {
    initialProps: { of: root },
  });
  await waitFor(() => expect(result.current.known).toBe(true));
  rerender({ of: other });
  expect(result.current.known).toBe(false);
  await waitFor(() => expect(asked).toContain(`/api/v1${other}/summary`));
  await act(async () => go([200, { mayAuthor: false, authorBlockedBy: "production" }]));
  await waitFor(() =>
    expect(result.current).toEqual({ known: true, readOnly: true, why: "production" }),
  );
});
