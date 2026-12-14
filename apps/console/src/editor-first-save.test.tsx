// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Me } from "./api.ts";
import { nextEditorKey } from "./kit/editorKey.ts";
import { usePath } from "./router.tsx";
import { Tenant } from "./screens/Tenant.tsx";
import { show } from "./testing.tsx";

// #207: a new thing's first save makes its draft and takes the editor to the thing's own address.
// The resource and docs editors were drawn anew there, and read the draft back: what was typed
// while the save was on its way was put back as the first save had it. The editor that saved it
// now stays, as the script and flow editors' do, and reads nothing back.

configure({ asyncUtilTimeout: 5000 });

const base = "/tenants/t1/workspaces/w1";
const me: Me = {
  principal: { type: "member", id: "m1", name: "Ada", email: "ada@acme.test" },
  instancePermissions: [],
  tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
};
type Answer = unknown | Promise<unknown>;
let routes: Record<string, (body: Record<string, unknown> | undefined) => Answer>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

beforeEach(() => {
  calls = [];
  routes = {
    [`GET ${base}`]: () => ({ id: "w1", slug: "dev", name: "Dev", type: "dev" }),
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const path = address.replace("/api/v1", "").split("?")[0] as string;
    calls.push({ method, url: path, body });
    const answer = routes[`${method} ${path}`];
    if (!answer && method === "GET" && /\/(drafts|resources|docs\/page)\//.test(path)) {
      return new Response(JSON.stringify({ title: "Not found", status: 404 }), { status: 404 });
    }
    const value = answer ? await answer(body) : method === "GET" ? { items: [] } : {};
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

function AtAddress() {
  return <Tenant tenantId="t1" me={me} path={usePath()} />;
}

/** A save held until `release`: the person goes on typing while it is on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>((done) => {
    release = done;
  });
  return { until, release: () => release() };
}

const puts = (url: string) => calls.filter((one) => one.method === "PUT" && one.url === url);
const reads = (url: string) => calls.filter((one) => one.method === "GET" && one.url === url);

test("a new thing's first save keeps its editor, for a resource of a kind as for a script", () => {
  const at = (from: string, to: string) => nextEditorKey({ at: from, key: from }, to);
  expect(at("resources/new/variable", "resources/edit/variable/orders/batch-size")).toBe(
    "resources/new/variable",
  );
  expect(at("docs/new", "docs/edit/handbook/faq")).toBe("docs/new");
  expect(at("flows/new", "flows/edit/orders/restock")).toBe("flows/new");
  // Another kind, or another thing, is another editor.
  expect(at("resources/new/variable", "resources/edit/trigger/orders/batch-size")).toBe(
    "resources/edit/trigger/orders/batch-size",
  );
  expect(at("resources/edit/variable/a", "resources/edit/variable/b")).toBe(
    "resources/edit/variable/b",
  );
});

test("a new resource keeps what is typed while its first save is on its way", async () => {
  const draft = `${base}/drafts/orders/batch-size`;
  const first = held();
  let firstBody: Record<string, unknown> | undefined;
  routes[`PUT ${draft}`] = async (sent) => {
    const saves = puts(draft).length;
    if (saves === 1) {
      firstBody = sent?.body as Record<string, unknown>;
      await first.until;
    }
    return { body: sent?.body, revision: saves };
  };
  // Were the draft read back, it would answer what the first save made.
  routes[`GET ${draft}`] = () => ({ body: firstBody, revision: 1 });
  history.replaceState(null, "", "/t/t1/workspaces/w1/resources/new/variable");
  show(<AtAddress />);
  fireEvent.change(await screen.findByLabelText("Path of the new variable"), {
    target: { value: "orders/batch-size" },
  });
  const purpose = () => screen.getByLabelText("What it is for") as HTMLInputElement;
  fireEvent.change(purpose(), { target: { value: "How many orders." } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(puts(draft)).toHaveLength(1));
  fireEvent.change(purpose(), { target: { value: "How many orders at once." } });
  first.release();
  await waitFor(() =>
    expect(location.pathname).toBe("/t/t1/workspaces/w1/resources/edit/variable/orders/batch-size"),
  );
  // What was typed during the save is on the screen, and is what is saved next.
  await waitFor(() =>
    expect(puts(draft).at(-1)?.body?.body).toMatchObject({
      description: "How many orders at once.",
    }),
  );
  expect(purpose().value).toBe("How many orders at once.");
  expect(reads(draft)).toEqual([]);
}, 15000);

test("a new page keeps what is typed while its first save is on its way", async () => {
  const draft = `${base}/drafts/handbook/faq`;
  const first = held();
  let firstSource = "";
  routes[`GET ${base}/docs`] = () => ({ apps: [], pages: [], tables: [] });
  routes["GET /help/manifest.json"] = () => ({
    version: "0.5.0",
    pages: [],
    topics: {},
    terms: {},
  });
  routes[`PUT ${draft}`] = async (sent) => {
    const saves = puts(draft).length;
    if (saves === 1) {
      firstSource = (sent?.body as { source?: string } | undefined)?.source ?? "";
      await first.until;
    }
    return { revision: saves };
  };
  // Were the page read back, it would answer what the first save made.
  routes[`GET ${base}/docs/page/handbook/faq`] = () => ({
    page: { path: "handbook/faq", title: "Questions", state: "new", revision: 1 },
    source: firstSource,
    revision: 1,
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/docs/new?at=handbook/faq&title=Questions");
  show(<AtAddress />);
  const box = () => screen.getByLabelText("Source of handbook/faq") as HTMLTextAreaElement;
  await screen.findByLabelText("Source of handbook/faq");
  fireEvent.change(box(), { target: { value: "---\ntitle: Questions\n---\n\nFirst.\n" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(puts(draft)).toHaveLength(1));
  const later = "---\ntitle: Questions\n---\n\nFirst, and then more.\n";
  fireEvent.change(box(), { target: { value: later } });
  first.release();
  await waitFor(() => expect(location.pathname).toBe("/t/t1/workspaces/w1/docs/edit/handbook/faq"));
  // The page's editor is the same one, with what was typed during the save.
  await new Promise((done) => setTimeout(done, 300));
  expect(box().value).toBe(later);
}, 15000);

test("a page started in a folder (New › Page on the folder page) starts its path in it (#766)", async () => {
  routes[`GET ${base}/docs`] = () => ({ apps: [], pages: [], tables: [] });
  routes["GET /help/manifest.json"] = () => ({
    version: "0.5.0",
    pages: [],
    topics: {},
    terms: {},
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/docs/new?in=handbook");
  show(<AtAddress />);
  const field = (await screen.findByRole("textbox", { name: /^Path/ })) as HTMLInputElement;
  expect(field.value).toBe("handbook/");
  // Nothing is wrong yet: the name is still to be typed.
  expect(screen.queryByText(/A path is lowercase/)).toBeNull();
}, 15000);
