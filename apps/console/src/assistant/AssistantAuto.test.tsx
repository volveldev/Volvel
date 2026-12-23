// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SideDock } from "../help/SideDock.tsx";
import { openAssistant, resetHelp } from "../help/store.ts";
import { show } from "../testing.tsx";
import { useAssistantAccess } from "./access.ts";
import { type Action, type Conversation, resetChats } from "./chat.ts";

const API = "/api/v1/tenants/t1";
const BASE = `${API}/assistant`;

let state: Record<string, unknown>;
let kept: Conversation;
let calls: { url: string; method: string; body: Record<string, unknown> }[];
/** How the next write on an action or the mode is answered. */
let refusal: { status: number; code: string; detail: string } | undefined;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const stopped = () =>
  new Response(`event: stop\ndata: ${JSON.stringify({ reason: "end", message: "" })}\n\n`);

const DRAFT = {
  kind: "flow",
  path: "x",
  parts: [],
  body: { before: null, after: {} },
  link: "/t/t1/workspaces/w1/flows/x",
  before: "",
  after: "",
  beforeLabel: "",
  afterLabel: "",
  file: "",
  base: { revision: null, create: true },
};

function conversation(actions: Partial<Action>[], results: Record<string, unknown> = {}) {
  kept = {
    id: "c1",
    title: "Auto",
    mode: "ask_first",
    workspace: null,
    messages: [
      {
        id: "m1",
        seq: 1,
        role: "user",
        parts: [{ type: "text", text: "Do it" }],
        stop: null,
        stopMessage: null,
        createdAt: new Date().toISOString(),
      },
      {
        id: "m2",
        seq: 2,
        role: "assistant",
        parts: [
          { type: "text", text: "Working." },
          ...actions.map((one) => ({
            type: "tool_call" as const,
            id: one.callId ?? "",
            name: one.tool ?? "",
            input: {},
          })),
        ],
        stop: "end",
        stopMessage: null,
        createdAt: new Date().toISOString(),
      },
      ...Object.entries(results).map(([callId, content], index) => ({
        id: `m${3 + index}`,
        seq: 3 + index,
        role: "tool" as const,
        parts: [{ type: "tool_result" as const, callId, name: "t", content, isError: false }],
        stop: null,
        stopMessage: null,
        createdAt: new Date().toISOString(),
      })),
    ],
    actions: actions.map(
      (one) =>
        ({
          messageId: "m2",
          status: "done",
          inputs: [],
          workspace: null,
          wroteAgain: false,
          createdAt: new Date().toISOString(),
          decidedAt: null,
          summary: "",
          tool: "",
          ...one,
        }) as Action,
    ),
  } as Conversation;
}

const autoDraft = (extra: Partial<Action> = {}): Partial<Action> => ({
  id: "a1",
  callId: "call1",
  tool: "save_flow_draft",
  summary: "Save a draft of `x`.",
  diff: DRAFT as never,
  auto: true,
  undoneAt: null,
  ...extra,
});

const question = (extra: Partial<Action> = {}): Partial<Action> => ({
  id: "q1",
  callId: "call2",
  tool: "ask_person",
  summary: "Which one?",
  status: "pending",
  expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  diff: {
    kind: "question",
    question: "Which workspace?",
    choices: ["Sandbox", "Production"],
  } as never,
  ...extra,
});

beforeEach(() => {
  state = { state: "ready", auto: true };
  calls = [];
  refusal = undefined;
  conversation([]);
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
    if (url === BASE) return json(state);
    if (url.startsWith(`${BASE}/conversations?`) && method === "GET") {
      return json({ items: [], nextCursor: null, keptDays: 90 });
    }
    if (url === `${BASE}/conversations` && method === "POST") {
      calls.push({ url, method, body: JSON.parse(String(init.body)) });
      return json({ id: "c1" }, 201);
    }
    if (url === `${BASE}/conversations/c1` && method === "GET") return json(structuredClone(kept));
    if (method !== "GET") {
      calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : {} });
      if (refusal) return json(refusal, refusal.status);
      if (url.endsWith("/undo") || url === `${BASE}/conversations/c1`) return json({});
      return stopped();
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

async function opened(id: string | null = "c1") {
  show(<Screen />);
  act(() => openAssistant(id));
  await within(panel()).findByRole("textbox", { name: "Message the assistant" });
}
// The label's words are pressed, as a person does (a click on the control itself is doubled by the DOM stand-in).
const autoSwitch = () =>
  waitFor(() => {
    const found = panel().querySelector(
      "[data-assistant-auto] label span span",
    ) as HTMLElement | null;
    if (!found) throw new Error("no switch");
    return found;
  });

describe("a change that the reply never began, because it was stopped", () => {
  test("draws no line of its own: the reply's end names it", async () => {
    conversation([autoDraft()], { call2: { leftOut: true, error: "It was not done." } });
    const reply = kept.messages[1];
    if (!reply) throw new Error("no reply");
    reply.parts.push({ type: "tool_call", id: "call2", name: "draft_resource", input: {} });
    reply.stop = "stopped";
    reply.stopMessage = "Stopped. This change was not made: Save a draft of y.";
    show(<Screen />);
    act(() => openAssistant("c1"));
    await within(panel()).findByText(/This change was not made: Save a draft of y\./);
    expect(panel().querySelectorAll("[data-auto-action]")).toHaveLength(1);
    expect(panel().querySelectorAll("[data-tool]")).toHaveLength(0);
  });
});

describe("the Auto switch (#288)", () => {
  test("shows beside the composer, named Auto, and says what it does", async () => {
    await opened(null);
    const one = await within(panel()).findByRole("switch", { name: /^Auto/ });
    expect(one.getAttribute("aria-checked")).toBe("false");
    const box = panel().querySelector("[data-assistant-auto]") as HTMLElement;
    expect(box.textContent).toMatch(/^Auto/);
    expect(box.textContent).toMatch(/every change waits for you/);
    fireEvent.click(await autoSwitch());
    await waitFor(() => expect(box.getAttribute("data-assistant-auto")).toBe("on"));
    expect(box.textContent).toMatch(
      /by itself.*asks before saving code, running, pausing, canceling, approving, sharing, binding or removing/,
    );
  });

  test("is absent when a tenant admin turned Auto off", async () => {
    state = { state: "ready", auto: false };
    await opened(null);
    expect(within(panel()).queryByRole("switch")).toBeNull();
    expect(panel().querySelector("[data-assistant-auto]")).toBeNull();
  });

  test("in a chat, turning it on sends the mode", async () => {
    await opened();
    fireEvent.click(await autoSwitch());
    await waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    console.log("CALLS", JSON.stringify(calls));
    expect(calls[0]).toMatchObject({
      url: `${BASE}/conversations/c1`,
      method: "PATCH",
      body: { mode: "auto" },
    });
  });

  test("a refusal that Auto is off is said in an alert", async () => {
    refusal = { status: 409, code: "auto_off", detail: "Auto is off for this instance." };
    await opened();
    fireEvent.click(await autoSwitch());
    const alert = await within(panel()).findByRole("alert");
    expect(alert.textContent).toBe("Auto is off for this instance.");
  });

  test("in a new chat, on before the first message, creates the chat in Auto", async () => {
    await opened(null);
    fireEvent.click(await autoSwitch());
    const box = within(panel()).getByRole("textbox", { name: "Message the assistant" });
    fireEvent.change(box, { target: { value: "Build me a flow" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls[0]).toMatchObject({
      url: `${BASE}/conversations`,
      method: "POST",
      body: { workspaceId: "w1", mode: "auto" },
    });
  });
});

describe("what Auto did by itself (#288)", () => {
  const done = {
    call1: { saved: { revision: 1, path: "x" }, link: "/t/t1/workspaces/w1/flows/x" },
  };

  test("is a quiet line in the past tense, with a link and Undo that is posted", async () => {
    conversation([autoDraft()], done);
    await opened();
    const line = await waitFor(() => {
      const found = panel().querySelector('[data-auto-action="done"]') as HTMLElement | null;
      if (!found) throw new Error("no line");
      return found;
    });
    expect(line.textContent).toMatch(/Saved a draft of/);
    expect(line.textContent).not.toMatch(/Save a draft/);
    expect(within(line).getByRole("link", { name: /Open the draft/ })).toBeTruthy();
    fireEvent.click(within(line).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      url: `${BASE}/conversations/c1/actions/a1/undo`,
      method: "POST",
    });
  });

  test("one whose end nobody knows says so, with the way to see it, and offers no Undo (#1385)", async () => {
    const words =
      "Volvel stopped while it did this, so it is not known whether it was done. Look at the draft before you ask for it again.";
    const action = autoDraft();
    conversation([
      {
        ...action,
        status: "failed",
        result: { isError: true, content: { unknown: true, error: words } },
      },
    ]);
    await opened();
    const line = await waitFor(() => {
      const found = panel().querySelector('[data-auto-action="unknown"]') as HTMLElement | null;
      if (!found) throw new Error("no line");
      return found;
    });
    expect(line.textContent).toContain(words);
    expect(line.textContent).not.toContain("It did not work");
    // Only what was done is said in the past.
    expect(line.textContent).not.toContain("Saved a draft");
    expect(within(line).getByRole("link", { name: "Open the draft" })).toBeTruthy();
    expect(within(line).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("a refused Undo says why on that line", async () => {
    refusal = {
      status: 409,
      code: "changed",
      detail: "The draft changed since. Nothing was undone.",
    };
    conversation([autoDraft()], done);
    await opened();
    fireEvent.click(await within(panel()).findByRole("button", { name: "Undo" }));
    const alert = await within(panel()).findByRole("alert");
    expect(alert.textContent).toBe("The draft changed since. Nothing was undone.");
    expect(alert.closest("[data-auto-action]")).toBeTruthy();
  });

  test("a dashboard Auto made: Made, its link, and Undo; once undone it says it is deleted (#380)", async () => {
    const link = "/t/t1/workspaces/w1/dashboards/d1";
    const made = autoDraft({
      tool: "save_my_dashboard",
      summary:
        'Create your dashboard "Orders" in `sandbox`, with 1 widget. Only you see it until you share it.',
      diff: {
        kind: "dashboard",
        id: null,
        title: "Orders",
        link: null,
        before: "",
        after: "title: Orders\n",
        base: { revision: null, create: true },
      } as never,
    });
    const result = {
      call1: { dashboard: { id: "d1", title: "Orders", revision: 1, new: true }, link },
    };
    conversation([made], result);
    await opened();
    const line = await waitFor(() => {
      const found = panel().querySelector('[data-auto-action="done"]') as HTMLElement | null;
      if (!found) throw new Error("no line");
      return found;
    });
    expect(line.textContent).toMatch(/^Done by itself: Created your dashboard "Orders"/);
    expect(
      within(line).getByRole("link", { name: "Open the dashboard" }).getAttribute("href"),
    ).toBe(link);
    fireEvent.click(within(line).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    cleanup();
    resetChats();
    conversation([{ ...made, undoneAt: new Date().toISOString() }], result);
    await opened();
    await within(panel()).findByText(/The dashboard it made is deleted\./);
  });

  test("an undone one says so and offers no Undo", async () => {
    conversation([autoDraft({ undoneAt: new Date().toISOString() })], done);
    await opened();
    await within(panel()).findByText(/You undid this/);
    expect(panel().querySelector('[data-auto-action="undone"]')).toBeTruthy();
    expect(within(panel()).queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("a question from the assistant (#288)", () => {
  const card = () =>
    within(panel()).findByRole("region", { name: "A question from the assistant" });

  test("shows the question, a button per choice and a field", async () => {
    conversation([question()]);
    await opened();
    const region = await card();
    expect(within(region).getByText("Which workspace?")).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Sandbox" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Production" })).toBeTruthy();
    expect(within(region).getByRole("textbox", { name: "Your answer" })).toBeTruthy();
  });

  test("a long answer wraps inside its button and keeps to the card's width (#864)", async () => {
    const long = `${"A public API read by a connection and a code step, ".repeat(3)}`.slice(0, 120);
    expect(long).toHaveLength(120);
    conversation([
      question({
        diff: { kind: "question", question: "Where from?", choices: [long, "A file"] } as never,
      }),
    ]);
    await opened();
    const region = await card();
    expect(within(region).getByRole("group", { name: "Answers to select" })).toBeTruthy();
    // happy-dom draws no layout: the browser test in e2e/assistant.spec.ts measures it in a
    // 340 px panel. Here, the classes that let it wrap win over the shared button's one line.
    const classes = within(region)
      .getByRole("button", { name: long.trim() })
      .className.split(/\s+/);
    for (const one of [
      "max-w-full",
      "whitespace-normal!",
      "h-auto!",
      "justify-start!",
      "text-left",
      "[overflow-wrap:anywhere]",
    ]) {
      expect(classes).toContain(one);
    }
    // Buttons elsewhere stay on one line.
    expect(within(region).getByRole("button", { name: "Answer" }).className).not.toMatch(
      /whitespace-normal/,
    );
  });

  test("a choice is sent as the answer", async () => {
    conversation([question()]);
    await opened();
    fireEvent.click(within(await card()).getByRole("button", { name: "Production" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      url: `${BASE}/conversations/c1/actions/q1`,
      method: "POST",
      body: { decision: "answer", answer: "Production" },
    });
  });

  test("the person's own words are sent with Answer", async () => {
    conversation([question()]);
    await opened();
    const region = await card();
    fireEvent.change(within(region).getByRole("textbox", { name: "Your answer" }), {
      target: { value: "  The staging one " },
    });
    fireEvent.click(within(region).getByRole("button", { name: "Answer" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ decision: "answer", answer: "The staging one" });
  });

  test("Don't answer declines", async () => {
    conversation([question()]);
    await opened();
    fireEvent.click(within(await card()).getByRole("button", { name: "Don't answer" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ decision: "decline" });
  });

  test("an answered one says what was answered", async () => {
    conversation([question({ status: "done", decidedAt: new Date().toISOString() })], {
      call2: { answer: "Sandbox" },
    });
    await opened();
    const region = await card();
    await within(region).findByText(/You answered:/);
    expect(region.textContent).toMatch(/You answered: Sandbox/);
    expect(within(region).queryByRole("button", { name: "Sandbox" })).toBeNull();
  });
});
