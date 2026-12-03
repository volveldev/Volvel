// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { InterfaceBody, PageWidget } from "@volvel/manifest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  APPLIED_LABEL,
  applyInEditor,
  type DraftProposal,
  openEditorFor,
} from "./kit/proposals.tsx";
import { InterfaceBuilder } from "./screens/builder/AppBuilder.tsx";
import { show } from "./testing.tsx";

/**
 * A change the assistant proposed for an app, applied by Apply in the open builder (#376): one
 * step to undo, saved by the builder's own autosave.
 */

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const text = (id: string, words: string) =>
  ({
    id,
    type: "core/text",
    title: id,
    at: { x: 0, y: 0, w: 12, h: 3 },
    config: { text: words },
  }) as PageWidget;
const bodyOf = (title: string, words: string): InterfaceBody => ({
  title,
  pages: [{ id: "money", title: "Money", widgets: [text("a", words)] }],
});
const PUBLISHED = bodyOf("Sales", "one");
let puts: InterfaceBody[];

beforeEach(() => {
  puts = [];
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const path = address.split("?")[0] as string;
    const send = (status: number, reply: unknown) =>
      new Response(JSON.stringify(reply), { status });
    if (address === `${api}/summary`) return send(200, { mayAuthor: true });
    if (method === "PUT" && path === `${api}/drafts/screens/sales`) {
      const sent = JSON.parse(init.body as string);
      puts.push(sent.body);
      return send(200, { revision: puts.length + 1, body: sent.body });
    }
    if (method !== "GET") return send(200, {});
    if (path === `${api}/interfaces/screens/sales`) return send(200, { body: PUBLISHED });
    if (path === `${api}/drafts/screens/sales`) return send(200, { revision: 1, body: PUBLISHED });
    if (path === `${api}/interfaces`)
      return send(200, {
        items: [
          { path: "screens/sales", title: "Sales", deployed: true, app: "sales", draft: true },
        ],
      });
    if (path === `${api}/queries/schema`)
      return send(200, { tables: [], functions: [], maySql: false });
    if (path === `${api}/docs`) return send(200, { apps: [], pages: [] });
    if (path === `${api}/widget-data`) return send(200, { inputs: {} });
    return send(200, { items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const proposal = (parts: string[], before: InterfaceBody, after: InterfaceBody): DraftProposal => ({
  kind: "interface",
  path: "screens/sales",
  file: "screens/sales.interface.yaml",
  before: "",
  after: "",
  beforeLabel: "Deployed",
  afterLabel: "The assistant's draft",
  base: { revision: null, create: false },
  parts,
  body: { before: before as never, after: after as never },
  link: `${link}/screens/edit/screens/sales`,
});
const open = async () => {
  show(<InterfaceBuilder root={root} link={link} path="screens/sales" />);
  await screen.findByRole("heading", { name: "On this page" });
  await waitFor(() => expect(openEditorFor("interface", "screens/sales")).toBe(true));
};

describe("Apply in the open app builder", () => {
  test("lands as one step to undo, saved by the autosave; Undo takes back exactly it", async () => {
    await open();
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(["title", "pages"], PUBLISHED, bodyOf("Sales board", "two")),
      );
    });
    expect(applied).toEqual({ applied: true });
    await waitFor(() => expect(puts.length).toBeGreaterThanOrEqual(1));
    expect(puts.at(-1)).toEqual(bodyOf("Sales board", "two"));

    fireEvent.click(screen.getByRole("button", { name: `Undo ${APPLIED_LABEL}` }));
    await waitFor(() => expect(puts.at(-1)).toEqual(PUBLISHED));
  });

  test("a change to pages the person changed since is refused, and nothing is saved", async () => {
    await open();
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(["pages"], bodyOf("Sales", "other"), bodyOf("Sales", "two")),
      );
    });
    expect(applied).toMatchObject({ applied: false, reason: "changed" });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(puts).toEqual([]);
  });
});
