// @vitest-environment happy-dom
import { act, cleanup, configure, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { applyInEditor, type DraftProposal, openEditorFor } from "./kit/proposals.tsx";
import { ResourceEditor } from "./screens/ResourceEditor.tsx";
import { show } from "./testing.tsx";

/**
 * A change the assistant proposed, applied by Apply in the open schedule or trigger editor
 * (#376): checked against what is on screen, laid on it as one change, and saved by the
 * editor's own autosave. This editor keeps no history to undo from.
 */

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";
let puts: Record<string, unknown>[];

const HOOK = { type: "webhook", script: "orders/sync", enabled: true };
const SCHEDULE = { script: "orders/sync", cron: "0 2 * * *", input: { full: true } };

beforeEach(() => {
  puts = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const path = address.split("?")[0] as string;
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === "PUT") {
      const body = JSON.parse(init.body as string).body;
      puts.push(body);
      return json({ body, revision: puts.length });
    }
    if (path === `${api}/drafts/orders/nightly` || path === `${api}/drafts/orders/hook`)
      return json({ title: "Not Found", status: 404, detail: "none" }, 404);
    if (path === `${api}/resources/orders/nightly`)
      return json({ ownership: "ui", body: SCHEDULE });
    if (path === `${api}/resources/orders/hook`) return json({ ownership: "ui", body: HOOK });
    if (path === `${api}/resources`)
      return json({ items: [{ path: "orders/sync", kind: "script", body: {} }] });
    if (path === `${api}/scripts`) return json({ items: [{ path: "orders/sync" }] });
    if (path.includes("/schedule-preview"))
      return json({ times: ["2026-12-01T02:00:00.000Z", "2026-12-02T02:00:00.000Z"] });
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const proposal = (
  parts: string[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  kind: DraftProposal["kind"] = "schedule",
  at = "orders/nightly",
): DraftProposal => ({
  kind,
  path: at,
  file: "orders/nightly.schedule.yaml",
  before: "",
  after: "",
  beforeLabel: "Deployed",
  afterLabel: "The assistant's draft",
  base: { revision: null, create: false },
  parts,
  body: { before, after },
  link: `${link}/resources/edit/${kind}/${at}`,
});

describe("Apply in the open schedule editor", () => {
  test("lays the change on the form and the autosave saves it", async () => {
    show(<ResourceEditor root={root} link={link} kind="schedule" path="orders/nightly" editable />);
    await waitFor(() => expect(openEditorFor("schedule", "orders/nightly")).toBe(true));
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(["cron"], SCHEDULE, { ...SCHEDULE, cron: "0 4 * * *" }),
      );
    });
    expect(applied).toEqual({ applied: true });
    await waitFor(() => expect(puts).toHaveLength(1), { timeout: 15_000 });
    expect(puts[0]).toEqual({ ...SCHEDULE, cron: "0 4 * * *" });
  });

  test("Undo in the toast puts back what was there, and the autosave saves it", async () => {
    show(<ResourceEditor root={root} link={link} kind="schedule" path="orders/nightly" editable />);
    await waitFor(() => expect(openEditorFor("schedule", "orders/nightly")).toBe(true));
    await act(async () => {
      await applyInEditor(proposal(["cron"], SCHEDULE, { ...SCHEDULE, cron: "0 4 * * *" }));
    });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(puts.at(-1)).toEqual(SCHEDULE), { timeout: 15_000 });
  });

  test("Ctrl+Z takes the change back while nothing else was typed", async () => {
    show(<ResourceEditor root={root} link={link} kind="schedule" path="orders/nightly" editable />);
    await waitFor(() => expect(openEditorFor("schedule", "orders/nightly")).toBe(true));
    await act(async () => {
      await applyInEditor(proposal(["cron"], SCHEDULE, { ...SCHEDULE, cron: "0 4 * * *" }));
    });
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(puts.at(-1)).toEqual(SCHEDULE), { timeout: 15_000 });
  });

  test("a trigger takes the change and Undo brings the old settings back", async () => {
    show(<ResourceEditor root={root} link={link} kind="trigger" path="orders/hook" editable />);
    await waitFor(() => expect(openEditorFor("trigger", "orders/hook")).toBe(true));
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(["enabled"], HOOK, { ...HOOK, enabled: false }, "trigger", "orders/hook"),
      );
    });
    expect(applied).toEqual({ applied: true });
    await waitFor(() => expect(puts.at(-1)).toMatchObject({ enabled: false }), {
      timeout: 15_000,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(puts.at(-1)).toMatchObject({ enabled: true }), {
      timeout: 15_000,
    });
  });

  test("a schedule that changed since the assistant read it is refused, and nothing is saved", async () => {
    show(<ResourceEditor root={root} link={link} kind="schedule" path="orders/nightly" editable />);
    await waitFor(() => expect(openEditorFor("schedule", "orders/nightly")).toBe(true));
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(["cron"], { ...SCHEDULE, cron: "0 1 * * *" }, { ...SCHEDULE, cron: "0 4 * * *" }),
      );
    });
    expect(applied).toMatchObject({ applied: false, reason: "changed" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(puts).toEqual([]);
  });

  test("a schedule editor takes no trigger, and a read-only one refuses", async () => {
    show(
      <ResourceEditor
        root={root}
        link={link}
        kind="schedule"
        path="orders/nightly"
        editable={false}
      />,
    );
    await waitFor(() => expect(openEditorFor("schedule", "orders/nightly")).toBe(true));
    expect(openEditorFor("trigger", "orders/nightly")).toBe(false);
    expect(
      await applyInEditor(proposal(["cron"], SCHEDULE, { ...SCHEDULE, cron: "0 4 * * *" })),
    ).toMatchObject({ applied: false, reason: "read_only" });
    expect(screen.queryByTestId("assistant-applying")).toBeNull();
  });
});
