// @vitest-environment happy-dom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { InterfaceBody, PageWidget } from "@volvel/manifest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { InterfaceBuilder } from "./screens/builder/AppBuilder.tsx";
import { show } from "./testing.tsx";

// P34: an app with no draft yet is opened from what is published, without asking for the draft:
// the browser would log the answer's 404 as an error in the console of every person who opens it.

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const published: InterfaceBody = {
  title: "Sales",
  pages: [
    {
      id: "money",
      title: "Money",
      widgets: [
        {
          id: "a",
          type: "core/text",
          title: "a",
          at: { x: 0, y: 0, w: 12, h: 3 },
          config: { text: "a" },
        } as PageWidget,
      ],
    },
  ],
};
let calls: string[];
/** What the instance holds once the builder has saved: the list then says there is a draft. */
let saved: InterfaceBody | undefined;
/** The draft as the first save left it: what a read of it answered while a later change waited. */
let first: InterfaceBody | undefined;
/** Lets a read of the draft be answered: until then it is on its way. */
let release: () => void;

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  calls = [];
  saved = undefined;
  first = undefined;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const routes: Record<string, unknown> = {
    [`${api}/summary`]: { mayAuthor: true, authorBlockedBy: null },
    [`${api}/interfaces/screens/sales`]: { body: published },
    [`${api}/interfaces`]: {
      items: [
        { path: "screens/sales", title: "Sales", deployed: true, draft: false, app: "sales" },
      ],
    },
    [`${api}/drafts`]: { items: [] },
    [`${api}/apps`]: { items: [{ path: "sales", url: "https://sales.example" }] },
    [`${api}/group-keys`]: { items: [] },
    [`${api}/flows`]: { items: [] },
    [`${api}/scripts`]: { items: [] },
    [`${api}/queries/schema`]: { tables: [], functions: [], maySql: false },
    [`${api}/widget-data`]: { inputs: {} },
    [`${api}/resources`]: { items: [] },
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const where = address.split("?")[0] as string;
    // What was read: a write is not counted.
    if ((init.method ?? "GET") === "GET") calls.push(where);
    if (where === `${api}/drafts/screens/sales` && init.method === "PUT") {
      saved = (JSON.parse(String(init.body)) as { body: InterfaceBody }).body;
      first ??= saved;
      return new Response(JSON.stringify({ revision: 1, body: saved }), { status: 200 });
    }
    // Once there is a draft, the list says so, and reading it answers the first save.
    if (saved && where === `${api}/interfaces`) {
      const items = [{ path: "screens/sales", title: "Sales", deployed: true, draft: true }];
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    if (saved && where === `${api}/drafts/screens/sales`) {
      await held;
      return new Response(JSON.stringify({ revision: 1, body: first }), { status: 200 });
    }
    const reply = routes[where];
    return reply === undefined
      ? new Response(JSON.stringify({ detail: "No mock" }), { status: 404 })
      : new Response(JSON.stringify(reply), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("an app the list says has no draft is opened without asking for its draft", async () => {
  show(<InterfaceBuilder root={root} link="/t/t1/workspaces/w1" path="screens/sales" />);
  await screen.findByRole("heading", { name: "On this page" });
  expect(calls).not.toContain(`${api}/drafts/screens/sales`);
});

// #201: the first save makes a draft, and every read is asked again after a write; the list then
// said there was a draft, and the builder read it and put the page back as it was saved, over a
// change made while the save was on its way (a phone setting chosen a moment after another).
test("the builder's own first save does not read the draft back over a change made since", async () => {
  show(<InterfaceBuilder root={root} link="/t/t1/workspaces/w1" path="screens/sales" />);
  await screen.findByRole("heading", { name: "On this page" });
  const rename = (to: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Rename the app" }));
    const field = screen.getByLabelText("Name of the app") as HTMLInputElement;
    fireEvent.change(field, { target: { value: to } });
    fireEvent.keyDown(field, { key: "Enter" });
  };
  rename("Takings");
  await waitFor(() => expect(saved?.title).toBe("Takings"), { timeout: 4000 });
  // Changed again while the reads the save started are on their way, then they come back.
  rename("Receipts");
  release();
  await waitFor(() => expect(saved?.title).toBe("Receipts"), { timeout: 4000 });
  expect(screen.getByRole("heading", { name: "Receipts", level: 1 })).toBeTruthy();
  // The draft is never read back: what the builder holds is what it saved.
  expect(calls).not.toContain(`${api}/drafts/screens/sales`);
}, 15000);
