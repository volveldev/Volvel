// @vitest-environment happy-dom

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { InterfaceBody } from "@volvel/manifest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AppBuilder } from "./screens/builder/AppBuilder.tsx";
import { show } from "./testing.tsx";

// #275: the builder's saves go one after another, each on the revision the one before it
// returned. Two saves on their way at once sent the same revision; the server refused the second
// as someone else's, and Publish stayed off for good.

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const published: InterfaceBody = {
  title: "Sales",
  pages: [{ id: "money", title: "Money", widgets: [] }],
};
/** The server's draft: a save names the revision it is based on, or it is refused. */
let server: { revision: number; body: InterfaceBody };
/** How long the server takes to answer a save. */
let slow: number;
let puts: { revision: number | undefined; title: string }[];

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  server = { revision: 1, body: published };
  slow = 0;
  puts = [];
  const routes: Record<string, unknown> = {
    [`GET ${api}/interfaces/screens/sales`]: { body: published },
    [`GET ${api}/interfaces`]: {
      items: [{ path: "screens/sales", title: "Sales", deployed: true, app: "sales" }],
    },
    [`GET ${api}/drafts`]: { items: [{ path: "screens/sales" }] },
    [`GET ${api}/apps`]: { items: [{ path: "sales", url: "https://sales.example" }] },
    [`GET ${api}/group-keys`]: { items: [] },
    [`GET ${api}/flows`]: { items: [] },
    [`GET ${api}/scripts`]: { items: [] },
    [`GET ${api}/queries/schema`]: { tables: [], functions: [], maySql: false },
    [`GET ${api}/widget-data`]: { inputs: {} },
    [`GET ${api}/resources`]: { items: [] },
    [`GET ${api}/summary`]: { mayAuthor: true, authorBlockedBy: null },
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const key = `${method} ${address.split("?")[0]}`;
    if (key === `GET ${api}/drafts/screens/sales`) {
      return Response.json({ revision: server.revision, body: server.body, problems: [] });
    }
    if (key === `PUT ${api}/drafts/screens/sales`) {
      const sent = JSON.parse(String(init.body)) as { revision?: number; body: InterfaceBody };
      puts.push({ revision: sent.revision, title: sent.body.title });
      await new Promise((done) => setTimeout(done, slow));
      if (sent.revision !== server.revision) {
        return Response.json(
          { status: 409, code: "draft_changed", detail: "Someone else saved this draft." },
          { status: 409 },
        );
      }
      server = { revision: server.revision + 1, body: sent.body };
      return Response.json({ revision: server.revision, body: sent.body, problems: [] });
    }
    if (key in routes) return Response.json(routes[key]);
    return Response.json({ detail: "No mock" }, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async () => {
  show(<AppBuilder root={root} link="/t/t1/workspaces/w1" path="screens/sales" />);
  await screen.findByRole("heading", { name: "On this page" });
};
const rename = (title: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Rename the app" }));
  const field = screen.getByLabelText("Name of the app") as HTMLInputElement;
  fireEvent.change(field, { target: { value: title } });
  fireEvent.keyDown(field, { key: "Enter" });
};
const wait = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));
const publishOff = () =>
  screen
    .getAllByRole("button", { name: "Publish" })
    .every((one) => (one as HTMLButtonElement).disabled);

test("a change made while a save is on its way is saved after it, on the revision it returned", async () => {
  await open();
  // Each save takes longer than the wait before the next one starts.
  slow = 1500;
  rename("Takings");
  await wait(1000);
  expect(puts).toHaveLength(1);
  rename("Takings 2026");
  await waitFor(() => expect(server.body.title).toBe("Takings 2026"), { timeout: 6000 });
  expect(puts).toEqual([
    { revision: 1, title: "Takings" },
    { revision: 2, title: "Takings 2026" },
  ]);
  expect(screen.queryByRole("button", { name: "Load their version" })).toBeNull();
  await waitFor(() => expect(publishOff()).toBe(false));
}, 15000);

test("opening the publish check while an autosave is on its way waits for it and does not save twice on one revision", async () => {
  await open();
  slow = 1200;
  rename("Takings");
  await wait(900);
  expect(puts).toHaveLength(1);
  // A change, and the check at once: it saves what is unsaved after the save on its way, not beside it.
  rename("Takings 2026");
  fireEvent.click(screen.getByRole("button", { name: /draft change/ }));
  expect(await screen.findByText("What publishing does", {}, { timeout: 6000 })).toBeTruthy();
  expect(puts).toEqual([
    { revision: 1, title: "Takings" },
    { revision: 2, title: "Takings 2026" },
  ]);
  expect(screen.queryByRole("button", { name: "Load their version" })).toBeNull();
  expect(publishOff()).toBe(false);
}, 15000);

test("someone else's save is still a clash: nothing more is sent, and Publish is off until theirs is loaded", async () => {
  await open();
  server = { revision: 5, body: { ...published, title: "Theirs" } };
  rename("Mine");
  await screen.findByRole("button", { name: "Load their version" }, { timeout: 4000 });
  expect(screen.getByText(/Not saved: Someone else saved this draft/)).toBeTruthy();
  await waitFor(() => expect(publishOff()).toBe(true));
  await wait(1000);
  expect(puts).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Load their version" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load theirs" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Load their version" })).toBeNull(),
  );
  // Their version is the one now open; a change saves on their revision.
  rename("On theirs");
  await waitFor(() => expect(server.body.title).toBe("On theirs"), { timeout: 4000 });
  expect(puts.at(-1)).toEqual({ revision: 5, title: "On theirs" });
  await waitFor(() => expect(publishOff()).toBe(false));
}, 15000);
