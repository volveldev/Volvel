// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ScriptEditor } from "./screens/Authoring.tsx";
import { AppBuilder } from "./screens/builder/AppBuilder.tsx";
import { FlowEditor } from "./screens/FlowEditor.tsx";
import { ModelEditor } from "./screens/ModelEditor.tsx";
import { ResourceEditor } from "./screens/ResourceEditor.tsx";
import { answer, show } from "./testing.tsx";

// Every editor that deploys its own draft keeps one rule (#1086, #1090, #1091). The server here
// holds the draft as the real one does: a save names the draft it is based on, or that there is
// none, or it is refused, and a deploy takes the draft away.

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";
const path = "orders/thing";

type Body = Record<string, unknown>;
let kind: string;
let draft: { revision: number; body: Body } | undefined;
let deployed: Body | undefined;
let refused: number;
let deploys: Body[];
let puts: Body[];
/** Set to hold the answer of a deploy until `letDeployGo` is called. */
let holdDeploy: boolean;
let letDeployGo: () => void;

beforeEach(() => {
  history.replaceState(null, "", "/");
  deployed = undefined;
  refused = 0;
  deploys = [];
  puts = [];
  holdDeploy = false;
  letDeployGo = () => {};
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: /min-width/.test(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const at = address.split("?")[0] as string;
    const sent = init.body ? JSON.parse(String(init.body)) : {};
    const missing = () => Response.json({ status: 404, detail: "none" }, { status: 404 });
    if (at.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    if (at === `${api}/drafts/${path}`) {
      if (method === "GET")
        return draft ? Response.json({ path, kind, deleted: false, ...draft }) : missing();
      if (sent.revision !== draft?.revision) {
        refused += 1;
        return Response.json(
          { status: 409, code: "draft_changed", detail: "Someone else saved this draft." },
          { status: 409 },
        );
      }
      draft = { revision: (draft?.revision ?? 0) + 1, body: sent.body };
      puts.push(sent.body);
      return Response.json({ path, kind, deleted: false, ...draft });
    }
    if (at === `${api}/drafts`)
      return Response.json({ items: draft ? [{ path, kind, deleted: false }] : [] });
    if (at === `${api}/changes/preview`) return Response.json({ possible: true, refusal: null });
    if (at === `${api}/changes/deploy`) {
      deployed = draft?.body;
      deploys.push(deployed as Body);
      draft = undefined;
      if (holdDeploy)
        await new Promise<void>((done) => {
          letDeployGo = done;
        });
      return Response.json({ bundleVersion: 7 });
    }
    if (at === `${api}/resources/${path}` || at === `${api}/interfaces/${path}`)
      return deployed
        ? Response.json({ path, kind, version: 7, ownership: "ui", body: deployed })
        : missing();
    if (at === `${api}/interfaces`)
      return Response.json({
        items: [{ path, title: "Thing", app: null, draft: draft !== undefined }],
      });
    if (at === `${api}/summary`) return Response.json({ mayAuthor: true, authorBlockedBy: null });
    if (at === `${api}/docs`) return Response.json({ apps: [], pages: [], folders: [] });
    if (at === `${api}/queries/schema`)
      return Response.json({ tables: [], functions: [], maySql: true, maySave: true });
    if (at === `${api}/models/check`)
      return Response.json({ problems: [], inputs: [], columns: [], preview: {} });
    if (at === `${api}/models/status`) return Response.json({ pausedFolders: [], models: [] });
    if (at === `${api}/models/graph`) return Response.json({ models: [], edges: [], order: [] });
    if (at === `${api}/alert-settings`) return Response.json({ default: {} });
    if (at === `${api}/models/next-runs`) return Response.json({ nextRuns: [] });
    if (at === `${api}/schedule-preview`) return Response.json({ times: [] });
    if (at === api) return Response.json({ id: "w1", name: "Dev", type: "dev" });
    return Response.json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settle = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));
const typeIn = (label: string) => async (value: string) => {
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
};
const shownIn = (label: string) => () =>
  (screen.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement).value;
/** The Deploy menu's first choice, which every editor but the model's and the app's has. */
const deployThis = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Deploy" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "This change only" }));
};

interface Editor {
  name: string;
  kind: string;
  body: Body;
  ui: ReactElement;
  type: (value: string) => Promise<void>;
  shown: () => string;
  saved: (body: Body) => unknown;
  deploy: () => Promise<void>;
}
/** What ResourceEditor opens, each with a setting of its own that is changed. */
const resource = (of: string, body: Body, label: string, key: string): Editor => ({
  name: of,
  kind: of,
  body,
  ui: <ResourceEditor root={root} link={link} kind={of as never} path={path} editable />,
  type: typeIn(label),
  shown: shownIn(label),
  saved: (one) => one[key],
  deploy: deployThis,
});
const about = "What it is for";
const editors: Editor[] = [
  {
    name: "script",
    kind: "script",
    body: { source: { language: "typescript", code: "export default 1;" } },
    ui: <ScriptEditor root={root} link={link} path={path} editable />,
    type: typeIn(`Source of ${path}`),
    shown: shownIn(`Source of ${path}`),
    saved: (one) => (one.source as { code: string }).code,
    deploy: deployThis,
  },
  {
    name: "flow",
    kind: "flow",
    body: { nodes: { start: { type: "trigger", trigger: { type: "manual" } } }, edges: [] },
    ui: <FlowEditor root={root} link={link} path={path} />,
    type: typeIn("What it does"),
    shown: shownIn("What it does"),
    saved: (one) => one.description,
    deploy: deployThis,
  },
  {
    name: "model",
    kind: "model",
    body: { sql: "select 1 as n" },
    ui: <ModelEditor root={root} link={link} path={path} editable />,
    type: typeIn(`SQL of ${path}`),
    shown: shownIn(`SQL of ${path}`),
    saved: (one) => one.sql,
    deploy: async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^Deploy/ }));
      await answer("Deploy");
    },
  },
  {
    name: "app",
    kind: "interface",
    body: { title: "Thing", pages: [{ id: "one", title: "One", widgets: [] }] },
    ui: <AppBuilder root={root} link={link} path={path} />,
    type: async (value) => {
      fireEvent.click(await screen.findByRole("button", { name: "Rename the app" }));
      const field = screen.getByLabelText("Name of the app");
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: "Enter" });
    },
    shown: () => document.body.textContent ?? "",
    saved: (one) => one.title,
    deploy: async () => {
      fireEvent.click(
        (await screen.findAllByRole("button", { name: "Publish" }))[0] as HTMLElement,
      );
      const go = await screen.findByRole("button", { name: /^Publish \d+ change/ });
      await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(go);
    },
  },
  resource("connection", { connector: "http" }, about, "description"),
  resource("connection_group", { connector: "http" }, about, "description"),
  resource("variable", {}, about, "description"),
  resource("event", { payload: { type: "object" } }, about, "description"),
  resource("data_source", { connector: "postgres" }, about, "description"),
  resource("schedule", { script: "a/b", cron: "0 8 * * *" }, about, "description"),
  resource("trigger", { type: "event", event: "a/b", script: "a/b" }, about, "description"),
];

const noClash = () =>
  expect(screen.queryByRole("button", { name: "Load their version" })).toBeNull();

describe.each(editors)("the $name editor", (editor) => {
  beforeEach(async () => {
    kind = editor.kind;
    draft = { revision: 3, body: editor.body };
    show(editor.ui);
  });

  test("a change after its deploy is saved as a new draft", async () => {
    await editor.deploy();
    await waitFor(() => expect(deploys).toHaveLength(1));
    await settle(50);
    await editor.type("changed after");
    await waitFor(() => expect(puts).toHaveLength(1), { timeout: 6000 });
    expect(editor.saved(puts[0] as Body)).toBe("changed after");
    expect(refused).toBe(0);
    noClash();
  }, 20_000);

  test("what is typed while it deploys stays, waits for the deploy, and is a new draft", async () => {
    holdDeploy = true;
    await editor.deploy();
    await waitFor(() => expect(deploys).toHaveLength(1));
    await editor.type("typed meanwhile");
    // Longer than any editor waits before it saves by itself: nothing is sent into the deploy.
    await settle(3300);
    expect(puts).toHaveLength(0);
    expect(refused).toBe(0);
    await act(async () => letDeployGo());
    await waitFor(() => expect(puts).toHaveLength(1), { timeout: 6000 });
    expect(editor.saved(puts[0] as Body)).toBe("typed meanwhile");
    expect(editor.shown()).toContain("typed meanwhile");
    expect(refused).toBe(0);
    noClash();
  }, 20_000);

  test("a draft saved in another tab is not deployed unseen, nor saved over", async () => {
    await screen.findAllByRole("button", { name: /^(Deploy|Publish)/ });
    const theirs = { revision: 4, body: { ...editor.body, description: "theirs" } };
    draft = theirs;
    await editor.deploy();
    expect(await screen.findByRole("button", { name: "Load their version" })).toBeTruthy();
    expect(deploys).toHaveLength(0);
    await editor.type("mine");
    await settle(3300);
    expect(draft).toEqual(theirs);
  }, 20_000);
});

test("the model editor's read after a save does not take another tab's revision as its own (#1090)", async () => {
  kind = "model";
  draft = { revision: 3, body: { sql: "select 1 as n" } };
  show(<ModelEditor root={root} link={link} path={path} editable />);
  const type = typeIn(`SQL of ${path}`);
  await screen.findByRole("button", { name: /^Deploy/ });
  // The other tab saves after this one's save is answered and before its read is.
  const real = globalThis.fetch;
  let saved = false;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const read = (init.method ?? "GET") === "GET" && address === `${api}/drafts/${path}`;
    if (read && puts.length === 1 && !saved) {
      saved = true;
      draft = { revision: (draft?.revision ?? 0) + 1, body: { sql: "theirs" } };
    }
    return real(address, init);
  });
  await type("select 2 as mine");
  await waitFor(() => expect(saved).toBe(true), { timeout: 6000 });
  await settle(50);
  await type("select 3 as mine");
  expect(
    await screen.findByRole("button", { name: "Load their version" }, { timeout: 6000 }),
  ).toBeTruthy();
  expect(draft?.body).toEqual({ sql: "theirs" });
}, 20_000);

test("a flow whose draft another tab deployed can be loaded again and changed", async () => {
  kind = "flow";
  const flow = editors.find((one) => one.name === "flow") as Editor;
  draft = { revision: 3, body: flow.body };
  show(flow.ui);
  await screen.findByRole("button", { name: "Deploy" });
  deployed = { ...flow.body, description: "deployed there" };
  draft = undefined;
  await flow.type("mine");
  fireEvent.click(
    await screen.findByRole("button", { name: "Load their version" }, { timeout: 6000 }),
  );
  await answer("Load theirs");
  await waitFor(() => expect(flow.shown()).toBe("deployed there"));
  noClash();
  await flow.type("mine again");
  await waitFor(() => expect(puts).toHaveLength(1), { timeout: 6000 });
  expect(puts[0]?.description).toBe("mine again");
}, 20_000);
