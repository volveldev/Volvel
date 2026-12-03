// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  APPLIED_LABEL,
  applyInEditor,
  type DraftProposal,
  openEditorFor,
} from "./kit/proposals.tsx";
import { DashboardView } from "./screens/Dashboards.tsx";
import { show } from "./testing.tsx";

/**
 * A change the assistant proposed for a dashboard the workspace keeps, applied by Apply in the
 * open page editor (#376): one step to undo, saved by the editor's own save.
 */

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const note = (text: string) => ({
  id: "note",
  type: "core/text",
  at: { x: 0, y: 0, w: 6, h: 2 },
  config: { text },
});
type Body = { title?: string; widgets: ReturnType<typeof note>[] };
const DEPLOYED: Body = { widgets: [note("Counted weekly.")] };
let puts: { body: Body; revision?: number }[];

beforeEach(() => {
  puts = [];
  history.replaceState(null, "", "/?edit=1");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const path = address.split("?")[0] as string;
    const send = (status: number, reply: unknown) =>
      new Response(reply === null ? null : JSON.stringify(reply), { status });
    if (method === "PUT" && path === `${api}/drafts/boards/lending`) {
      const sent = JSON.parse(init.body as string);
      puts.push(sent);
      return send(200, {
        path: "boards/lending",
        kind: "dashboard",
        key: "boards/lending",
        title: null,
        deleted: false,
        revision: puts.length,
        schemaVersion: 3,
        body: sent.body,
      });
    }
    if (method !== "GET") return send(204, null);
    if (path === `${api}/drafts/boards/lending`) return send(404, { detail: "none" });
    if (path === `${api}/resources/boards/lending`)
      return send(200, {
        id: "r1",
        kind: "dashboard",
        path: "boards/lending",
        title: "Lending",
        ownership: "ui",
        updatedAt: "2026-11-13T10:00:00.000Z",
        body: DEPLOYED,
      });
    if (path === `${api}/widget-data`) return send(200, { inputs: {} });
    return send(200, { items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const proposal = (before: Body, after: Body): DraftProposal => ({
  kind: "dashboard",
  path: "boards/lending",
  file: "boards/lending.dashboard.yaml",
  before: "",
  after: "",
  beforeLabel: "Deployed",
  afterLabel: "The assistant's draft",
  base: { revision: null, create: false },
  parts: ["widgets"],
  body: { before: before as never, after: after as never },
  link: `${link}/dashboards/at/boards/lending`,
});
const withNote = (text: string): Body => ({ widgets: [note(text)] });
const open = async () => {
  show(<DashboardView root={root} link={link} id="at/boards/lending" editable />);
  await screen.findByRole("button", { name: /^Add to page/ });
  await waitFor(() => expect(openEditorFor("dashboard", "boards/lending")).toBe(true));
};

describe("Apply in the open dashboard editor", () => {
  test("lands as one step to undo, saved by the editor; Undo takes back exactly it", async () => {
    await open();
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(proposal(DEPLOYED, withNote("Counted daily.")));
    });
    expect(applied).toEqual({ applied: true });
    await waitFor(() => expect(puts.length).toBeGreaterThanOrEqual(1));
    expect(puts.at(-1)?.body.widgets[0]?.config.text).toBe("Counted daily.");

    fireEvent.click(screen.getByRole("button", { name: `Undo ${APPLIED_LABEL}` }));
    await waitFor(() => expect(puts.at(-1)?.body.widgets[0]?.config.text).toBe("Counted weekly."));
  });

  test("a change to widgets the person changed since is refused, and nothing is saved", async () => {
    await open();
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(withNote("Counted monthly."), withNote("Counted daily.")),
      );
    });
    expect(applied).toMatchObject({ applied: false, reason: "changed" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(puts).toEqual([]);
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
  });

  test("a dashboard that is only looked at is not open for the assistant", async () => {
    history.replaceState(null, "", "/");
    show(<DashboardView root={root} link={link} id="at/boards/lending" editable />);
    await screen.findByText(/Kept by the workspace/);
    expect(openEditorFor("dashboard", "boards/lending")).toBe(false);
  });
});
