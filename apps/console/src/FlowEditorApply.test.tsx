// @vitest-environment happy-dom
import { act, cleanup, configure, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  APPLIED_LABEL,
  applyInEditor,
  type DraftProposal,
  mergeProposal,
  openEditorFor,
} from "./kit/proposals.tsx";
import { FlowEditor } from "./screens/FlowEditor.tsx";
import { show } from "./testing.tsx";

/**
 * A change the assistant proposed, applied by Apply in the open flow editor (#266, decision
 * 0010, 3): checked against what the person changed since, landed as one step to undo, and saved
 * by the editor's own autosave.
 */

vi.mock("@xyflow/react", async (original) => ({
  ...(await original<typeof import("@xyflow/react")>()),
  MiniMap: () => null,
}));
configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

type Body = {
  nodes: Record<string, Record<string, unknown>>;
  edges: { from: string; to: string }[];
};
const DEPLOYED: Body = {
  nodes: {
    start: { type: "trigger", trigger: { type: "manual" } },
    first: { type: "set", values: { a: "1" } },
    second: { type: "set", values: { b: "2" } },
  },
  edges: [
    { from: "start", to: "first" },
    { from: "first", to: "second" },
  ],
};
let puts: Body[];

beforeEach(() => {
  puts = [];
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = address.split("?")[0] as string;
    const send = (status: number, reply: unknown) =>
      new Response(reply === null ? null : JSON.stringify(reply), { status });
    if (method === "PUT" && path === `${api}/drafts/orders/sync`) {
      puts.push(JSON.parse(init.body as string).body);
      return send(200, { revision: puts.length });
    }
    if (method !== "GET") return send(204, null);
    if (path === `${api}/drafts/orders/sync`) return send(404, { code: "not_found", detail: "" });
    if (path === `${api}/flows/orders/sync`) return send(200, {});
    if (path === `${api}/resources/orders/sync`)
      return send(200, { ownership: "ui", body: DEPLOYED });
    return send(200, { items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const proposal = (parts: string[], before: Body, after: Body): DraftProposal => ({
  kind: "flow",
  path: "orders/sync",
  file: "orders/sync.flow.yaml",
  before: "",
  after: "",
  beforeLabel: "Deployed",
  afterLabel: "The assistant's draft",
  base: { revision: null, create: false },
  parts,
  body: { before: before as never, after: after as never },
  link: `${link}/flows/edit/orders/sync`,
});
const withSecond = (b: string): Body => ({
  ...DEPLOYED,
  nodes: { ...DEPLOYED.nodes, second: { type: "set", values: { b } } },
});
const lastSaved = async (count: number): Promise<Body> => {
  await waitFor(() => expect(puts.length).toBeGreaterThanOrEqual(count));
  return puts.at(-1) as Body;
};

describe("merging a proposal", () => {
  test("the parts it touches are laid on what the person has now; their other changes are kept", () => {
    const mine = {
      ...DEPLOYED,
      nodes: { ...DEPLOYED.nodes, first: { type: "set", values: { a: "typed" } } },
    };
    const merged = mergeProposal(mine, proposal(["nodes/second"], DEPLOYED, withSecond("3")));
    expect(merged).toEqual({
      ok: true,
      body: {
        ...DEPLOYED,
        nodes: {
          ...DEPLOYED.nodes,
          first: { type: "set", values: { a: "typed" } },
          second: { type: "set", values: { b: "3" } },
        },
      },
    });
  });

  test("a part the person changed since is refused, and a removed step is removed", () => {
    const mine = withSecond("mine");
    expect(mergeProposal(mine, proposal(["nodes/second"], DEPLOYED, withSecond("3")))).toEqual({
      ok: false,
      words:
        "This flow changed since the assistant read it. Ask again to have it propose the change from what is there now.",
    });
    const { second: _gone, ...rest } = DEPLOYED.nodes;
    const without = mergeProposal(
      DEPLOYED,
      proposal(["nodes/second"], DEPLOYED, { ...DEPLOYED, nodes: rest }),
    );
    expect(without.ok && Object.keys(without.body.nodes as object)).toEqual(["start", "first"]);
  });
});

describe("Apply in the open flow editor", () => {
  test("lands as one step to undo, saved by the autosave; Undo takes back exactly it", async () => {
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    await screen.findByText("second");
    await waitFor(() => expect(openEditorFor("flow", "orders/sync")).toBe(true));
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(proposal(["nodes/second"], DEPLOYED, withSecond("3")));
    });
    expect(applied).toEqual({ applied: true });
    const saved = await lastSaved(1);
    expect(saved.nodes.second).toEqual({ type: "set", values: { b: "3" } });
    expect(saved.nodes.first).toEqual(DEPLOYED.nodes.first);

    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.getAttribute("title")).toBe(`Undo: ${APPLIED_LABEL}`);
    fireEvent.click(undo);
    await waitFor(() => expect(puts.at(-1)?.nodes.second).toEqual(DEPLOYED.nodes.second));
  });

  test("a change to a step the person changed since is refused with 'changed since', and nothing moves", async () => {
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    await screen.findByText("second");
    await waitFor(() => expect(openEditorFor("flow", "orders/sync")).toBe(true));
    // The assistant read the flow when `second` said "0"; it says "2" here.
    let applied: unknown;
    await act(async () => {
      applied = await applyInEditor(proposal(["nodes/second"], withSecond("0"), withSecond("3")));
    });
    expect(applied).toMatchObject({ applied: false, reason: "changed" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(puts).toEqual([]);
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
  });

  test("a draft that is not open is said so", async () => {
    expect(
      await applyInEditor(proposal(["nodes/second"], DEPLOYED, withSecond("3"))),
    ).toMatchObject({
      applied: false,
      reason: "not_open",
    });
  });
});
