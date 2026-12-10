// @vitest-environment happy-dom
import { act, cleanup, configure, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { applyInEditor, type DraftProposal, openEditorFor } from "./kit/proposals.tsx";
import { Queries } from "./screens/Queries.tsx";
import { show } from "./testing.tsx";

/**
 * A change the assistant proposed, applied by Apply in the open query editor (#376): checked
 * against what the person has now, laid on the text, the description and the parameters, and
 * left for Save as typing is.
 */

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";
let puts: Record<string, unknown>[];

const BEFORE = { description: "Fees by device", sql: "select 1 as n" };

beforeEach(() => {
  puts = [];
  history.replaceState(null, "", "/?query=reports/fees");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const path = address.split("?")[0] as string;
    if (method === "PUT" && path === `${api}/drafts/reports/fees`) {
      const body = JSON.parse(init.body as string).body;
      puts.push(body);
      return Response.json({ revision: puts.length, body });
    }
    if (path === `${api}/queries/schema`)
      return Response.json({ tables: [], functions: [], maySql: true, maySave: true });
    if (path === `${api}/queries`) {
      return Response.json({
        items: [{ path: "reports/fees", ...BEFORE, parameters: [], ownership: "ui", draft: null }],
      });
    }
    return Response.json({ items: [] });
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
): DraftProposal => ({
  kind: "query",
  path: "reports/fees",
  file: "reports/fees.query.yaml",
  before: "",
  after: "",
  beforeLabel: "Deployed",
  afterLabel: "The assistant's draft",
  base: { revision: null, create: false },
  parts,
  body: { before, after },
  link: `${link}/queries?query=reports/fees`,
});

describe("Apply in the open query editor", () => {
  test("lays the text and the description on the screen, unsaved, ready for Save", async () => {
    show(<Queries root={root} link={link} />);
    const box = (await screen.findByLabelText("The query")) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe(BEFORE.sql));
    await waitFor(() => expect(openEditorFor("query", "reports/fees")).toBe(true));
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(["sql", "description"], BEFORE, {
          description: "Fees by reader",
          sql: "select 2 as n",
        }),
      );
    });
    expect(applied).toEqual({ applied: true });
    expect(box.value).toBe("select 2 as n");
    // What it is for is in the Details tab beside the rows (#674).
    fireEvent.click(screen.getByRole("tab", { name: "Details" }));
    expect(((await screen.findByLabelText("What it is for")) as HTMLInputElement).value).toBe(
      "Fees by reader",
    );
    // Saved by Save, as typing is.
    expect(puts).toEqual([]);
    // Save ▾, then Save query (#678).
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Save query/ }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ description: "Fees by reader", sql: "select 2 as n" });
  });

  test("a query that changed since the assistant read it is refused, and nothing moves", async () => {
    show(<Queries root={root} link={link} />);
    const box = (await screen.findByLabelText("The query")) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe(BEFORE.sql));
    await waitFor(() => expect(openEditorFor("query", "reports/fees")).toBe(true));
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(
        proposal(["sql"], { ...BEFORE, sql: "select 0 as n" }, { ...BEFORE, sql: "select 2" }),
      );
    });
    expect(applied).toMatchObject({ applied: false, reason: "changed" });
    expect(box.value).toBe(BEFORE.sql);
  });

  test("a query that is not open is said so", async () => {
    expect(
      await applyInEditor(proposal(["sql"], BEFORE, { ...BEFORE, sql: "select 2" })),
    ).toMatchObject({ applied: false, reason: "not_open" });
  });
});
