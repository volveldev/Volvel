// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { parse } from "@volvel/markup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SideDock } from "../help/SideDock.tsx";
import { openAssistant, resetHelp } from "../help/store.ts";
import { show } from "../testing.tsx";
import { modelOriginWords } from "./ActionCard.tsx";
import { useAssistantAccess } from "./access.ts";
import type { Action, Conversation, Message } from "./chat.ts";
import { resetChats } from "./chat.ts";

const API = "/api/v1/tenants/t1";
const BASE = `${API}/assistant`;

let kept: Conversation;
let decided: { action: string; body: Record<string, unknown> }[];
let sent: string[];
/** What a decision is answered with: a refusal, or nothing (then `onDecide` changes `kept`). */
let refusal: { status: number; code: string; detail: string } | undefined;
let onDecide: (action: Action, decision: string) => void;
let seq = 0;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const said = (stop: string, message = "") =>
  new Response(`event: stop\ndata: ${JSON.stringify({ reason: stop, message })}\n\n`, {
    status: 200,
  });

function message(role: Message["role"], parts: Message["parts"], stop: Message["stop"] = null) {
  seq += 1;
  const one: Message = {
    id: `m${seq}`,
    seq,
    role,
    parts,
    stop,
    stopMessage: null,
    createdAt: new Date().toISOString(),
  };
  kept.messages.push(one);
  return one;
}

const SANDBOX = { id: "w1", slug: "sandbox", name: "Sandbox", type: "dev" as const };
const PRODUCTION = { id: "w2", slug: "prod", name: "Production", type: "production" as const };

/** A conversation whose last reply waits on one card. */
function waiting(action: Partial<Action> & { tool: string; summary: string }, minutes = 30) {
  kept = { id: "c1", title: "Reorder", workspace: null, messages: [], actions: [] };
  message("user", [{ type: "text", text: "Reorder 40 of A-102" }]);
  const proposed = message(
    "assistant",
    [
      { type: "text", text: "I can start it." },
      { type: "tool_call", id: "call1", name: action.tool, input: {} },
    ],
    "waiting",
  );
  const created = new Date();
  kept.actions.push({
    id: "a1",
    messageId: proposed.id,
    status: "pending",
    callId: "call1",
    inputs: [],
    workspace: SANDBOX,
    wroteAgain: false,
    createdAt: created.toISOString(),
    expiresAt: new Date(created.getTime() + minutes * 60_000).toISOString(),
    decidedAt: null,
    ...action,
  });
}

const START = {
  tool: "start_inventory_reorder",
  summary: "Start `inventory/reorder` with sku A-102, quantity 40.",
  inputs: [
    { name: "sku", value: "A-102" },
    { name: "quantity", value: "40" },
  ],
};

/** The tool's answer, kept as the control plane keeps it. */
function answered(content: unknown, isError = false) {
  message("tool", [
    { type: "tool_result", callId: "call1", name: "start_inventory_reorder", content, isError },
  ]);
}

beforeEach(() => {
  seq = 0;
  decided = [];
  sent = [];
  refusal = undefined;
  onDecide = () => {};
  sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion")
      ? true
      : 1440 >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    if (url === BASE) return json({ state: "ready" });
    if (url === `${BASE}/conversations/c1` && method === "GET") return json(structuredClone(kept));
    if (url.startsWith(`${BASE}/conversations?`) && method === "GET") {
      return json({ items: [], nextCursor: null, keptDays: 90 });
    }
    const action = /\/conversations\/c1\/actions\/(\w+)$/.exec(url)?.[1];
    if (action) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      decided.push({ action, body });
      if (refusal) return json(refusal, refusal.status);
      const one = kept.actions.find((each) => each.id === action) as Action;
      onDecide(one, String(body.decision));
      return said("end");
    }
    if (url === `${BASE}/conversations/c1/messages`) {
      const body = JSON.parse(String(init.body)) as { text: string };
      sent.push(body.text);
      // A new message declines what waited (#269).
      for (const one of kept.actions) {
        if (one.status === "pending") {
          one.status = "declined";
          one.wroteAgain = true;
          one.decidedAt = new Date().toISOString();
        }
      }
      message("user", [{ type: "text", text: body.text }]);
      message("assistant", [{ type: "text", text: "All right, I left it." }], "end");
      return said("end");
    }
    if (url.startsWith(`${API}/workspaces/w1/flow-runs/`)) {
      return json({ status: "running", startedAt: new Date().toISOString(), finishedAt: null });
    }
    // A pipeline run is answered inside `pipelineRun`, with its model runs (#409).
    if (url.startsWith(`${API}/workspaces/w1/pipeline-runs/`)) {
      return json({
        pipelineRun: {
          status: "succeeded",
          createdAt: "2026-12-04T10:00:00Z",
          finishedAt: "2026-12-04T10:00:04Z",
        },
        modelRuns: [],
      });
    }
    return json({ detail: "Not found" }, 404);
  });
});
afterEach(() => {
  cleanup();
  resetChats();
  resetHelp();
  vi.unstubAllGlobals();
});

function Screen() {
  const access = useAssistantAccess("t1");
  return <SideDock tenantId="t1" workspaceId="w1" assistant={access} />;
}

const panel = () => screen.getByRole("complementary", { name: "Assistant" });
const card = () =>
  within(panel()).getByRole("region", { name: "A change the assistant asks to make" });

async function opened() {
  show(<Screen />);
  act(() => openAssistant("c1"));
  await within(panel())
    .findByRole("button", { name: "Do it" })
    .catch(() => undefined);
}

describe("a card to start a flow (#269)", () => {
  test("says what will happen first, then where and with what; nothing is focused for the person", async () => {
    waiting(START);
    await opened();
    const region = card();
    const text = region.textContent ?? "";
    // The effect, before the buttons (POLISH-010).
    expect(text.indexOf("Start inventory/reorder")).toBeLessThan(text.indexOf("Do it"));
    expect(within(region).getByText("Sandbox")).toBeTruthy();
    expect(within(region).getByText("sku")).toBeTruthy();
    expect(within(region).getByText("A-102")).toBeTruthy();
    expect(within(region).getByText("quantity")).toBeTruthy();
    expect(document.activeElement).not.toBe(within(region).getByRole("button", { name: "Do it" }));
    expect(document.activeElement).not.toBe(within(region).getByRole("button", { name: "Don't" }));
    // A screen reader is not told of a card that was there when the chat opened.
    expect(panel().querySelector("[data-assistant-cards]")?.textContent).toBe("");
    // The marker beside the composer leads to it.
    fireEvent.click(within(panel()).getByRole("button", { name: "Waiting for you" }));
    expect(document.activeElement).toBe(region);
  });

  test("Enter in the composer never confirms", async () => {
    waiting(START);
    await opened();
    const box = within(panel()).getByRole("textbox", { name: "Message the assistant" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(decided).toEqual([]);
  });

  test("Do it: done by you, with the run, which shows it running and links to its page", async () => {
    waiting(START);
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({ flowRunId: "01JRUN000000000", flow: "inventory/reorder", status: "running" });
    };
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByText(/Done by you/);
    expect(decided).toEqual([{ action: "a1", body: { decision: "do" } }]);
    const link = within(card()).getByRole("link", { name: /Open the run/ });
    expect(link.getAttribute("href")).toBe("/t/t1/workspaces/w1/runs/01JRUN000000000");
    expect(within(card()).getByText("Running")).toBeTruthy();
    expect(within(card()).queryByRole("button", { name: "Do it" })).toBeNull();
    // The outcome is said once.
    await waitFor(() =>
      expect(panel().querySelector("[data-assistant-cards]")?.textContent).toMatch(/^Done: Start/),
    );
  });

  test("Do it on a model's run: done by you, with its pipeline run, how it ended and a link to its page (#409)", async () => {
    waiting({
      tool: "run",
      summary:
        "Run the model `reports/by_clinic`, then the model that reads it: `reports/top`. Each writes its table again.",
      inputs: [],
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({
        pipelineRunId: "01JPIPE00000000",
        status: "running",
        models: [{ model: "reports/by_clinic", status: "queued" }],
        link: "/t/t1/workspaces/w1/pipeline-runs/01JPIPE00000000",
      });
    };
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByText(/Done by you/);
    const link = within(card()).getByRole("link", { name: /Open the run/ });
    expect(link.getAttribute("href")).toBe("/t/t1/workspaces/w1/pipeline-runs/01JPIPE00000000");
    expect(await within(card()).findByText("Succeeded")).toBeTruthy();
  });

  test("Do it pressed twice quickly writes once", async () => {
    waiting(START);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
    };
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/actions/a1")) await held;
      return inner(input, init);
    });
    await opened();
    const doIt = within(card()).getByRole("button", { name: "Do it" });
    fireEvent.click(doIt);
    fireEvent.click(doIt);
    release();
    await within(panel()).findByText(/Done by you/);
    expect(decided).toHaveLength(1);
  });

  test("Don't: you declined, and nothing is made", async () => {
    waiting(START);
    onDecide = (one) => {
      one.status = "declined";
      one.decidedAt = new Date().toISOString();
      answered("The person declined this, so it was not done.", true);
      message("assistant", [{ type: "text", text: "Fine, I did not start it." }], "end");
    };
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Don't" }));
    await within(panel()).findByText(/^You declined/);
    expect(decided).toEqual([{ action: "a1", body: { decision: "decline" } }]);
    expect(within(card()).queryByRole("link", { name: /Open the run/ })).toBeNull();
    expect(within(panel()).getByText("Fine, I did not start it.")).toBeTruthy();
  });

  test("typing while it waits declines it, and the record says so", async () => {
    waiting(START);
    await opened();
    const box = within(panel()).getByRole("textbox", { name: "Message the assistant" });
    fireEvent.change(box, { target: { value: "Actually, wait" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await within(panel()).findByText("Declined: you wrote again");
    expect(sent).toEqual(["Actually, wait"]);
    expect(decided).toEqual([]);
    expect(within(panel()).queryByRole("button", { name: "Waiting for you" })).toBeNull();
  });

  test("refused by the server: its words, and the card no longer offers Do it", async () => {
    waiting(START);
    refusal = {
      status: 403,
      code: "forbidden",
      detail:
        "This needs the flow_run:write permission, which you no longer hold here, so it was not done.",
    };
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByText(
      "Refused: This needs the flow_run:write permission, which you no longer hold here, so it was not done.",
    );
    expect(within(card()).queryByRole("button", { name: "Do it" })).toBeNull();
  });

  test("a step already decided, answered by the tool, is refused in its words", async () => {
    waiting({ ...START, status: "failed", decidedAt: new Date().toISOString() });
    answered({ error: "This step was already decided." }, true);
    await opened();
    expect(
      await within(panel()).findByText("Refused: This step was already decided."),
    ).toBeTruthy();
  });
});

test("a change whose end nobody knows says so and where to look, and cannot be pressed again (#1385)", async () => {
  waiting({ ...START, tool: "start" });
  Object.assign(kept.actions[0] as Action, {
    status: "failed",
    result: {
      isError: true,
      content: {
        unknown: true,
        error:
          "Volvel stopped while it did this, so it is not known whether it was done. Look at the workspace's runs before you ask for it again.",
      },
    },
  });
  await opened();
  const region = card();
  expect(region.getAttribute("data-confirmation")).toBe("unknown");
  expect(region.textContent).toContain("it is not known whether it was done");
  expect(region.textContent).not.toMatch(/Refused|Being done/);
  expect(within(region).getByRole("link", { name: "Open the runs" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/runs",
  );
  expect(within(region).queryByRole("button", { name: "Do it" })).toBeNull();
});

describe("reload and expiry", () => {
  test("a waiting card is read back as waiting, and Do it still works", async () => {
    waiting(START);
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
    };
    await opened();
    cleanup();
    resetChats();
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByText(/Done by you/);
  });

  test("past its time limit it reads Expired: ask again, and Ask again sends", async () => {
    waiting(START, -1);
    await opened();
    expect(await within(panel()).findByText("Expired: ask again")).toBeTruthy();
    expect(within(card()).queryByRole("button", { name: "Do it" })).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(sent[0]).toMatch(/^Propose this again/));
  });
});

describe("what a card lists", () => {
  test("each value is listed whole, as text, and a long one is cut until Show all", async () => {
    const to = `first@example.com${" ".repeat(120)}, second@example.com`;
    const long = Array.from({ length: 30 }, (_, n) => `line ${n + 1}`).join("\n");
    waiting({
      tool: "send_note",
      summary: "Use `send_note` with to first\\@example\\.com …",
      inputs: [
        { name: "to", value: to },
        { name: "note", value: "**Nothing runs.**" },
        { name: "body", value: long },
      ],
    });
    await opened();
    const values = [...card().querySelectorAll("[data-input-value]")];
    expect(values.map((one) => one.textContent)).toEqual([to, "**Nothing runs.**", long]);
    expect(card().querySelector("strong")).toBeNull();
    // Only the long one is cut, and Show all shows it whole.
    expect(values.map((one) => one.className.includes("line-clamp-12"))).toEqual([
      false,
      false,
      true,
    ]);
    const all = within(card()).getByRole("button", { name: "Show all" });
    expect(all.getAttribute("aria-expanded")).toBe("false");
    // The value is drawn as code; Show all is a button in the card's own type, as elsewhere.
    expect(values.every((one) => one.className.includes("font-mono"))).toBe(true);
    expect(all.closest(".font-mono")).toBeNull();
    fireEvent.click(all);
    expect(card().querySelectorAll("[data-input-value]")[2]?.className).not.toContain(
      "line-clamp-12",
    );
    expect(within(card()).getByRole("button", { name: "Show less" })).toBeTruthy();
  });
});

describe("Show all is offered only while part is hidden (#931)", () => {
  /** What the browser would measure: how tall the content is, and how much of it is in view. */
  const measured = (whole: number, inView: number) => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(whole);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(inView);
  };
  afterEach(() => vi.restoreAllMocks());
  const draft = () =>
    waiting({
      tool: "draft_flow",
      summary: "Save a draft of the flow `inventory/reorder` (new). Nothing is deployed.",
      diff: {
        kind: "flow",
        path: "inventory/reorder",
        before: "",
        after: "nodes:\n  start: {}\n",
        beforeLabel: "Nothing yet",
        afterLabel: "The assistant's draft",
        base: { revision: null, create: true },
        parts: ["nodes"],
        body: { before: null, after: { nodes: { start: {} }, edges: [] } },
        link: "/t/t1/workspaces/w1/flows/edit/inventory/reorder",
      },
    });
  const longValue = () =>
    waiting({
      tool: "send_note",
      summary: "Use `send_note` with note …",
      inputs: [{ name: "note", value: "word ".repeat(200) }],
    });

  test.each([
    ["a diff", draft],
    ["a value", longValue],
  ])("%s that is all in view has none, and one with a part hidden has it", async (_what, put) => {
    put();
    measured(80, 80);
    await opened();
    await waitFor(() =>
      expect(within(card()).queryByRole("button", { name: "Show all" })).toBeNull(),
    );
    cleanup();
    measured(900, 192);
    await opened();
    const all = await within(card()).findByRole("button", { name: "Show all" });
    expect(all.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(all);
    expect(
      within(card()).getByRole("button", { name: "Show less" }).getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("where a model's rows come from", () => {
  test("each name is drawn whole as code, and draws no formatting", () => {
    const names = ["a`b **c**", "[d](https://elsewhere.example)"];
    const words = modelOriginWords({
      writeMode: "replace",
      inputs: [],
      readers: [],
      problems: [],
      code: { connections: names, sources: ["``e``"] },
    } as never) as string;
    const [paragraph] = parse(words).children as {
      type: string;
      children: { type: string; value?: string }[];
    }[];
    expect(parse(words).children).toHaveLength(1);
    const code = paragraph?.children
      .filter((one) => one.type === "inlineCode")
      .map((one) => one.value);
    expect(code).toEqual([...names, "``e``"]);
    expect(
      paragraph?.children.every((one) => one.type === "text" || one.type === "inlineCode"),
    ).toBe(true);
    const extract = modelOriginWords({
      writeMode: "replace",
      inputs: [],
      readers: [],
      problems: [],
      extract: { source: "**src**", table: "t`x" },
    } as never) as string;
    const [line] = parse(extract).children as { children: { type: string; value?: string }[] }[];
    expect(
      line?.children.filter((one) => one.type === "inlineCode").map((one) => one.value),
    ).toEqual(["t`x", "**src**"]);
  });
});

describe("other kinds", () => {
  test("an approval in production is marked as production", async () => {
    waiting({
      tool: "decide_approval",
      summary: 'Approve "Reorder 40" in `inventory/reorder`, step `approve`.',
      workspace: PRODUCTION,
      inputs: [
        { name: "flowRunId", value: "01JRUN000000000" },
        { name: "node", value: "approve" },
        { name: "decision", value: "approve" },
      ],
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({ decided: "approved", flow: "inventory/reorder" });
    };
    await opened();
    expect(within(card()).getByText(/This is a production workspace/)).toBeTruthy();
    expect(within(card()).getAllByText("Production").length).toBeGreaterThan(0);
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    const link = await within(panel()).findByRole("link", { name: /Open the run/ });
    expect(link.getAttribute("href")).toBe("/t/t1/workspaces/w2/runs/01JRUN000000000");
  });

  test("a trigger paused: Paused, and a link to its row on the Triggers screen (#377)", async () => {
    waiting({
      tool: "pause_trigger",
      summary:
        "Pause the trigger `stock` of the flow `inventory/reorder`, which starts `inventory/reorder`.",
      inputs: [
        { name: "path", value: "inventory/reorder" },
        { name: "node", value: "stock" },
      ],
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({ trigger: "inventory/reorder", node: "stock", paused: true });
    };
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    const link = await within(panel()).findByRole("link", { name: /Open the trigger/ });
    expect(link.getAttribute("href")).toBe(
      "/t/t1/workspaces/w1/triggers?trigger=inventory%2Freorder%23stock",
    );
    expect(within(card()).getByText(/^Paused\./)).toBeTruthy();
  });

  test("a trigger resumed under the workspace's pause says it is still held", async () => {
    waiting({ tool: "resume_trigger", summary: "Resume the schedule `nightly`." });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({ trigger: "nightly", paused: false, stillHeldBy: "workspace" });
    };
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    const link = await within(panel()).findByRole("link", { name: /Open the trigger/ });
    expect(link.getAttribute("href")).toBe("/t/t1/workspaces/w1/triggers?trigger=nightly");
    expect(
      within(card()).getByText(/^Resumed\. The workspace's pause still holds it\./),
    ).toBeTruthy();
  });

  test("a dashboard's save shows its diff, names it, and once done opens it (#380)", async () => {
    const link = "/t/t1/workspaces/w1/dashboards/d1";
    waiting({
      tool: "save_my_dashboard",
      summary:
        'Save your dashboard "Orders": 2 lines changed. Your dashboards keep no earlier versions.',
      inputs: [{ name: "id", value: "d1" }],
      diff: {
        kind: "dashboard",
        id: "d1",
        title: "Orders",
        link,
        before: "title: Orders\n",
        after: "title: All orders\n",
        beforeLabel: "Saved, revision 1",
        afterLabel: "The assistant's change",
        base: { revision: 1, create: false },
      },
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({ dashboard: { id: "d1", title: "All orders", revision: 2, new: false }, link });
    };
    await opened();
    expect(within(card()).getByText(/Saved, revision 1/)).toBeTruthy();
    expect(within(card()).getByRole("link", { name: "Orders" }).getAttribute("href")).toBe(link);
    // The dashboard is named; its ID is not shown as an input.
    expect(within(card()).queryByText("d1")).toBeNull();
    expect(within(card()).queryByRole("button", { name: "Apply" })).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    const open = await within(panel()).findByRole("link", { name: "Open the dashboard" });
    expect(open.getAttribute("href")).toBe(link);
    expect(within(card()).getByText("Saved.")).toBeTruthy();
    expect(within(card()).queryByText(/Saved as a draft/)).toBeNull();
  });

  test("a dashboard's share names who sees it now and who will (#380)", async () => {
    waiting({
      tool: "share_my_dashboard",
      summary:
        'Share your dashboard "Desk" with the group Front desk (2 members). They can look and not change it, and each sees only the rows they may read. Now it is shown to only you.',
      diff: {
        kind: "dashboard",
        id: "d2",
        title: "Desk",
        link: "/t/t1/workspaces/w1/dashboards/d2",
        audience: { now: "only you", after: "the group Front desk (2 members)" },
      },
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({
        dashboard: { id: "d2", title: "Desk" },
        shownTo: "the group Front desk (2 members)",
        link: "/t/t1/workspaces/w1/dashboards/d2",
      });
    };
    await opened();
    expect(within(card()).getByText("Seen now by")).toBeTruthy();
    expect(within(card()).getByText("only you")).toBeTruthy();
    expect(within(card()).getByText("Will be seen by")).toBeTruthy();
    expect(within(card()).getAllByText("the group Front desk (2 members)").length).toBe(1);
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByText("Shown to the group Front desk (2 members).");
  });

  test("a dashboard deleted says so, with no link to what is gone (#380)", async () => {
    waiting({
      tool: "delete_my_dashboard",
      summary:
        'Delete your dashboard "Desk", with 1 widget. It is removed for you. No table and no row is touched. Deleting cannot be undone.',
      diff: {
        kind: "dashboard",
        id: "d2",
        title: "Desk",
        link: "/t/t1/workspaces/w1/dashboards/d2",
      },
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({
        dashboard: { id: "d2", title: "Desk" },
        deleted: true,
        link: "/t/t1/workspaces/w1/dashboards",
      });
    };
    await opened();
    expect(within(card()).getByText(/Deleting cannot be undone\./)).toBeTruthy();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByText("Deleted.");
    expect(within(card()).queryByRole("link", { name: "Open the dashboard" })).toBeNull();
    expect(within(card()).queryByRole("link", { name: "Desk" })).toBeNull();
  });

  test("a delete: the card says what uses it; once done, a draft that deletes it and the Deploy screen (#381)", async () => {
    const deploy = "/t/t1/workspaces/w1/release";
    waiting({
      tool: "delete_resource",
      summary:
        "Delete the script `hello/greet`: save a draft that removes it. Nothing is removed until someone deploys it. The flow `orders/run` names it: change it before it is deployed.",
      inputs: [
        { name: "kind", value: "script" },
        { name: "path", value: "hello/greet" },
      ],
      diff: { removes: "resource", kind: "script", path: "hello/greet", revision: null },
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({
        deletes: { kind: "script", path: "hello/greet", revision: 1 },
        deployed: false,
        link: deploy,
      });
    };
    await opened();
    expect(card().textContent).toContain(
      "The flow orders/run names it: change it before it is deployed.",
    );
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    const open = await within(panel()).findByRole("link", { name: "Open the Deploy screen" });
    expect(open.getAttribute("href")).toBe(deploy);
    expect(
      within(card()).getByText(
        "Saved a draft that deletes it. Nothing is removed until someone deploys it.",
      ),
    ).toBeTruthy();
  });

  test("a draft deleted: once done, it says what is deployed stays (#381)", async () => {
    waiting({
      tool: "discard_draft",
      summary:
        "Delete the draft of the flow `orders/run`, revision 2: it goes back to how it was last deployed.",
      diff: { removes: "draft", kind: "flow", path: "orders/run", revision: 2 },
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({
        discarded: { kind: "flow", path: "orders/run" },
        stillDeployed: true,
        link: "/t/t1/workspaces/w1/release",
      });
    };
    await opened();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByRole("link", { name: "Open the Deploy screen" });
    expect(
      within(card()).getByText("Draft deleted. What is deployed stays as it was."),
    ).toBeTruthy();
  });

  describe("a model draft's card (#409)", () => {
    const modelDiff = (model: Record<string, unknown>) =>
      ({
        kind: "model",
        path: "sales/daily",
        file: "sales/daily.model.yaml",
        before: "",
        after: "sql: select 1\n",
        beforeLabel: "Nothing yet",
        afterLabel: "The assistant's draft",
        base: { revision: null, create: true },
        parts: ["sql"],
        body: { before: null, after: { sql: "select 1" } },
        link: "/t/t1/workspaces/w1/pipelines/edit/sales/daily",
        model,
      }) as unknown as Action["diff"];
    const MODEL = {
      tool: "draft_model",
      summary: "Save a draft of the model `sales/daily` (new). Nothing is deployed.",
    };

    test("says how it writes, and that one model reads its table, naming it", async () => {
      waiting({
        ...MODEL,
        diff: modelDiff({
          writeMode: "merge",
          mergeKey: ["clinic"],
          inputs: ["orders"],
          readers: [{ kind: "model", path: "reports/top", how: "reads it in its SELECT" }],
          problems: [],
        }),
      });
      await opened();
      const model = within(card()).getByTestId("draft-model");
      expect(model.textContent).toMatch(/Updates rows by clinic\. Not run yet\./);
      expect(model.textContent).toMatch(/Read by 1 model/);
      expect(model.textContent).toContain("reports/top");
    });

    test("with nothing reading its table, says so", async () => {
      waiting({
        ...MODEL,
        diff: modelDiff({ writeMode: "replace", inputs: ["orders"], readers: [], problems: [] }),
      });
      await opened();
      const model = within(card()).getByTestId("draft-model");
      expect(model.textContent).toMatch(/Rebuilds the whole table\. Not run yet\./);
      expect(model.textContent).toContain("Nothing reads it.");
    });

    test("an extract says the source's table it copies, and the column it reads new rows by (#531)", async () => {
      waiting({
        ...MODEL,
        diff: modelDiff({
          writeMode: "merge",
          mergeKey: ["visit_no"],
          inputs: [],
          readers: [],
          problems: [],
          incremental: { by: "changed_at" },
          extract: { source: "old-records", table: "visit" },
        }),
      });
      await opened();
      const model = within(card()).getByTestId("draft-model");
      expect(model.textContent).toContain(
        "A worker copies the table visit from the data source old-records.",
      );
      expect(model.textContent).toMatch(
        /Updates rows by visit_no\. Reads rows newer than its newest changed_at, less 1 day\. Not run yet\./,
      );
    });

    test("an extract lists what the deploy review says of its types, as the extract editor does (#601)", async () => {
      const zone =
        "`placed_at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another.";
      waiting({
        ...MODEL,
        diff: modelDiff({
          writeMode: "replace",
          inputs: [],
          readers: [],
          problems: [],
          extract: { source: "vetsupply", table: "orders", notes: [zone] },
        }),
      });
      await opened();
      const notes = within(card()).getByRole("region", {
        name: "What the deploy review says of its types",
      });
      expect(notes.textContent).toContain(
        "placed_at is a time without a time zone: it is read as UTC. Name its zone under extract.zones if it is another.",
      );
      // After where its rows come from.
      const model = within(card()).getByTestId("draft-model");
      expect(model.textContent?.indexOf("A worker copies the table orders")).toBeLessThan(
        model.textContent?.indexOf("placed_at") ?? 0,
      );
    });

    test("a partitioned model says its partitions and how much is kept (#531)", async () => {
      waiting({
        ...MODEL,
        diff: modelDiff({
          writeMode: "merge",
          mergeKey: ["day"],
          inputs: ["visits"],
          readers: [],
          problems: [],
          incremental: { by: "day" },
          partition: { grain: "month", keep: "24 months" },
        }),
      });
      await opened();
      const model = within(card()).getByTestId("draft-model");
      expect(model.textContent).toContain("Updates rows by day, stored by month.");
      expect(model.textContent).toContain(
        "Partitions are months in UTC, each rewritten whole; it deletes what is older than 24 months.",
      );
    });

    test("a code model says its rows come from its code, and the connection it uses (#531)", async () => {
      waiting({
        ...MODEL,
        diff: modelDiff({
          writeMode: "replace",
          inputs: [],
          readers: [],
          problems: [],
          code: { connections: ["supplier"], sources: [] },
        }),
      });
      await opened();
      const model = within(card()).getByTestId("draft-model");
      expect(model.textContent).toContain(
        "Its rows come from its code, run on a worker, which uses the connection supplier.",
      );
    });
  });

  test("a draft shows its diff, and once done opens the draft in its editor; nothing is deployed", async () => {
    const link = "/t/t1/workspaces/w1/flows/edit/inventory/reorder";
    waiting({
      tool: "draft_flow",
      summary: "Save a draft of the flow `inventory/reorder` (new). Nothing is deployed.",
      diff: {
        kind: "flow",
        path: "inventory/reorder",
        file: "inventory/reorder.flow.yaml",
        before: "",
        after: "nodes:\n  start: {}\n",
        beforeLabel: "Nothing yet",
        afterLabel: "The assistant's draft",
        base: { revision: null, create: true },
        parts: ["nodes"],
        body: { before: null, after: { nodes: { start: {} }, edges: [] } },
        link,
      },
    });
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
      answered({ saved: { path: "inventory/reorder" }, deployed: false, link });
    };
    await opened();
    expect(within(card()).getByText("+ The assistant's draft")).toBeTruthy();
    expect(within(card()).getByText(/start: \{\}/)).toBeTruthy();
    fireEvent.click(within(card()).getByRole("button", { name: "Show all" }));
    expect(within(card()).getByRole("button", { name: "Show less" })).toBeTruthy();
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    const open = await within(panel()).findByRole("link", { name: "Open the draft" });
    expect(open.getAttribute("href")).toBe(link);
    expect(within(card()).getByText("Saved as a draft. Nothing is deployed.")).toBeTruthy();
  });
});

describe("what the assistant read", () => {
  test("three reads fold into Read 3 things, which opens to their names and arguments", async () => {
    kept = { id: "c1", title: "Runs", workspace: null, messages: [], actions: [] };
    message("user", [{ type: "text", text: "How did the last runs go?" }]);
    for (const id of ["r1", "r2", "r3"]) {
      message("assistant", [{ type: "tool_call", id, name: "read_run", input: { runId: id } }]);
      message("tool", [
        {
          type: "tool_result",
          callId: id,
          name: "read_run",
          content: { status: "succeeded", token: "[redacted]" },
          isError: false,
        },
      ]);
    }
    message("assistant", [{ type: "text", text: "All three succeeded." }], "end");
    show(<Screen />);
    act(() => openAssistant("c1"));
    const folded = await within(panel()).findByRole("button", { name: "Read 3 things" });
    expect(folded.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(folded);
    const line = within(panel()).getByRole("button", { name: /Read run r1/ });
    fireEvent.click(line);
    expect(within(panel()).getByText("read_run")).toBeTruthy();
    expect(within(panel()).getByText("runId: r1")).toBeTruthy();
    // What came back is shown as the server masked it.
    expect(panel().textContent).not.toMatch(/secret-value/);
  });
});

describe("the Chats view in the panel", () => {
  test("Escape, from the list or the header, goes back to the chat and leaves the panel open", async () => {
    waiting(START);
    await opened();
    for (const from of ["list", "header"] as const) {
      fireEvent.click(within(panel()).getByRole("button", { name: "Chats" }));
      await within(panel()).findByText("Your chats will be listed here.");
      const target =
        from === "list"
          ? within(panel()).getByText("Your chats will be listed here.")
          : within(panel()).getByRole("button", { name: "Back to the chat" });
      fireEvent.keyDown(target, { key: "Escape" });
      expect(within(panel()).getByRole("textbox", { name: "Message the assistant" })).toBeTruthy();
    }
  });
});

describe("a binding card's password (#379, #382)", () => {
  const BIND = {
    tool: "set_up_binding",
    summary: "Bind the data source `erp` in `sandbox` to `db.example:5432/erp` as `reader`.",
    diff: {
      binding: {
        kind: "data_source",
        path: "erp",
        connector: "postgres",
        stored: false,
        keepsStored: false,
      },
    } as unknown as Action["diff"],
  };

  test("what is typed on the card goes with Do it, in the request that decides it", async () => {
    waiting(BIND);
    onDecide = (one) => {
      one.status = "done";
      one.decidedAt = new Date().toISOString();
    };
    await opened();
    fireEvent.change(within(card()).getByLabelText("Password"), {
      target: { value: "s3cret-typed-here" },
    });
    fireEvent.click(within(card()).getByRole("button", { name: "Do it" }));
    await within(panel()).findByText(/Done by you/);
    expect(decided).toEqual([
      { action: "a1", body: { decision: "do", secret: "s3cret-typed-here" } },
    ]);
  });

  test("Don't sends no password", async () => {
    waiting(BIND);
    await opened();
    fireEvent.change(within(card()).getByLabelText("Password"), { target: { value: "typed" } });
    fireEvent.click(within(card()).getByRole("button", { name: "Don't" }));
    await waitFor(() => expect(decided).toHaveLength(1));
    expect(decided[0]?.body).toEqual({ decision: "decline" });
  });
});
