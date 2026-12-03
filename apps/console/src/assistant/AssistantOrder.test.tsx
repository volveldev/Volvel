// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { invalidatePrefix } from "../api.ts";
import { SideDock } from "../help/SideDock.tsx";
import { openAssistant, resetHelp } from "../help/store.ts";
import { show } from "../testing.tsx";
import { useAssistantAccess } from "./access.ts";
import type { Action, ChatMode, Conversation, Message } from "./chat.ts";
import { behindOf, isBusy, resetChats } from "./chat.ts";

/**
 * Several changes of one reply are decided in the order the instance proposed them (#460): only
 * the first waiting card is pressed, the ones after it say "After the one above.", and a refused
 * decision of any kind leaves the chat as it was.
 */

const API = "/api/v1/tenants/t1";
const BASE = `${API}/assistant`;
const PATH = `/tenants/t1/assistant/conversations/c1`;

let kept: Conversation;
let decided: { action: string; body: Record<string, unknown> }[];
let sent: string[];
/** How the next decision is answered: refused, cut off, or (by default) taken. */
let answerNext: ((action: Action) => Response | "offline") | undefined;
let seq = 0;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const said = (stop: string) =>
  new Response(`event: stop\ndata: ${JSON.stringify({ reason: stop, message: "" })}\n\n`, {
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

/** A reply that proposed these changes, in this order, all waiting. */
function proposed(
  cards: (Partial<Action> & { tool: string; summary: string })[],
  mode: ChatMode = "ask_first",
) {
  kept = {
    id: "c1",
    title: "Two",
    mode,
    workspace: null,
    messages: [],
    actions: [],
  };
  message("user", [{ type: "text", text: "Do both" }]);
  const reply = message(
    "assistant",
    [
      { type: "text", text: "Here they are." },
      ...cards.map((one, index) => ({
        type: "tool_call" as const,
        id: `call${index + 1}`,
        name: one.tool,
        input: {},
      })),
    ],
    "waiting",
  );
  const created = new Date();
  cards.forEach((one, index) => {
    kept.actions.push({
      id: `a${index + 1}`,
      messageId: reply.id,
      status: "pending",
      callId: `call${index + 1}`,
      inputs: [],
      workspace: SANDBOX,
      wroteAgain: false,
      createdAt: created.toISOString(),
      expiresAt: new Date(created.getTime() + 30 * 60_000).toISOString(),
      decidedAt: null,
      ...one,
    });
  });
}

const write = (n: number) => ({ tool: "write_note", summary: `Write note ${n}.` });

/** What the instance does on a decision it takes: the next card still waits, or the reply ends. */
function take(action: Action, decision: string) {
  action.status = decision === "decline" ? "declined" : "done";
  action.decidedAt = new Date().toISOString();
  const waits = kept.actions.some((one) => one.status === "pending");
  if (!waits) message("assistant", [{ type: "text", text: "All done." }], "end");
  return said(waits ? "waiting" : "end");
}

beforeEach(() => {
  seq = 0;
  decided = [];
  sent = [];
  answerNext = undefined;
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
    const id = /\/conversations\/c1\/actions\/(\w+)$/.exec(url)?.[1];
    if (id) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      decided.push({ action: id, body });
      const action = kept.actions.find((one) => one.id === id) as Action;
      const refused = answerNext?.(action);
      answerNext = undefined;
      if (refused === "offline") throw new TypeError("Failed to fetch");
      if (refused) return refused;
      // The instance's own order check.
      const earlier = kept.actions.filter((one) => one.messageId === action.messageId);
      if (earlier.slice(0, earlier.indexOf(action)).some((one) => one.status === "pending")) {
        return json(
          {
            code: "not_in_order",
            detail: "Decide the change proposed before this one first: they are decided in order.",
          },
          409,
        );
      }
      return take(action, String(body.decision));
    }
    if (url === `${BASE}/conversations/c1/messages`) {
      const body = JSON.parse(String(init.body)) as { text: string };
      sent.push(body.text);
      for (const one of kept.actions) {
        if (one.status === "pending") {
          one.status = "declined";
          one.wroteAgain = true;
        }
      }
      message("user", [{ type: "text", text: body.text }]);
      message("assistant", [{ type: "text", text: "All right." }], "end");
      return said("end");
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
const cardOf = (id: string) => document.getElementById(`assistant-action-${id}`) as HTMLElement;
const button = (id: string, name: string) => within(cardOf(id)).getByRole("button", { name });
const composer = () => within(panel()).getByRole("textbox", { name: "Message the assistant" });

async function opened() {
  show(<Screen />);
  act(() => openAssistant("c1"));
  await within(panel()).findAllByRole("button", { name: "Do it" });
}

/** Only `id` may be pressed; each other waiting card says it comes after the one above. */
function onlyFirst(id: string, behind: string[]) {
  expect(button(id, "Do it").getAttribute("aria-disabled")).toBeNull();
  expect(within(cardOf(id)).queryByText("After the one above.")).toBeNull();
  for (const one of behind) {
    const after = within(cardOf(one)).getByText("After the one above.");
    for (const name of ["Do it", "Don't"]) {
      const inactive = button(one, name);
      expect(inactive.getAttribute("aria-disabled")).toBe("true");
      // Heard with the reason; still reached by the keyboard.
      expect(inactive.getAttribute("aria-describedby")).toBe(after.id);
      expect(inactive.hasAttribute("disabled")).toBe(false);
    }
  }
}

/** Nothing is being written, and the message box takes a message. */
function usable() {
  expect(isBusy("t1", "c1")).toBe(false);
  expect(panel().querySelector("[data-streaming]")).toBeNull();
  expect(within(panel()).getByRole("button", { name: "Send" })).toBeTruthy();
  expect((composer() as HTMLTextAreaElement).disabled).toBe(false);
}

describe("behindOf", () => {
  test("the first waiting change of each reply is pressed; the others wait behind it", () => {
    const one = (id: string, messageId: string, status: Action["status"] = "pending") => ({
      id,
      messageId,
      status,
    });
    expect([
      ...behindOf([one("a", "m1", "done"), one("b", "m1"), one("c", "m1"), one("d", "m2")]),
    ]).toEqual(["c"]);
  });
});

describe("several cards in one turn (#460)", () => {
  test("two cards: only the first is pressed; Do it on it makes the second one pressable, with the focus", async () => {
    proposed([write(1), write(2)]);
    await opened();
    onlyFirst("a1", ["a2"]);
    // A press on the second does nothing, and nothing is sent.
    fireEvent.click(button("a2", "Do it"));
    fireEvent.click(button("a2", "Don't"));
    expect(decided).toEqual([]);
    // The message box stays open, and says what writing again does.
    expect(composer().getAttribute("aria-describedby")).toBeTruthy();
    expect(within(panel()).getByText("Writing again sets the waiting changes aside.")).toBeTruthy();

    fireEvent.click(button("a1", "Do it"));
    await waitFor(() => expect(within(cardOf("a1")).queryByText(/Done by you/)).toBeTruthy());
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
    expect(within(cardOf("a2")).queryByText("After the one above.")).toBeNull();
    // The focus is on the next card's first button, not at the top of the panel.
    await waitFor(() => expect(document.activeElement).toBe(button("a2", "Do it")));
    fireEvent.click(button("a2", "Do it"));
    await within(panel()).findByText("All done.");
    expect(decided.map((one) => one.action)).toEqual(["a1", "a2"]);
  });

  test("three cards: Don't on the first wakes the second, and the third waits for it", async () => {
    proposed([write(1), write(2), write(3)]);
    await opened();
    onlyFirst("a1", ["a2", "a3"]);
    fireEvent.click(button("a1", "Don't"));
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
    onlyFirst("a2", ["a3"]);
    fireEvent.click(button("a2", "Do it"));
    await waitFor(() => expect(button("a3", "Do it").getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(button("a3", "Don't"));
    await within(panel()).findByText("All done.");
    expect(decided.map((one) => [one.action, one.body.decision])).toEqual([
      ["a1", "decline"],
      ["a2", "do"],
      ["a3", "decline"],
    ]);
  });

  test("a question before a change: the change waits until the question is answered", async () => {
    proposed([
      {
        tool: "ask_person",
        summary: "Which one?",
        diff: { question: "Which one?", choices: ["A", "B"] },
      },
      write(2),
    ]);
    await opened();
    expect(within(cardOf("a2")).getByText("After the one above.")).toBeTruthy();
    expect(button("a2", "Do it").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("a1", "A"));
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
    expect(decided).toEqual([{ action: "a1", body: { decision: "answer", answer: "A" } }]);
  });

  test("a question behind a change says so, and its answers are inactive", async () => {
    proposed([
      write(1),
      {
        tool: "ask_person",
        summary: "Which one?",
        diff: { question: "Which one?", choices: ["A"] },
      },
    ]);
    await opened();
    const question = cardOf("a2");
    expect(within(question).getByText("After the one above.")).toBeTruthy();
    const choice = within(question).getByRole("button", { name: "A" });
    expect(choice.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(choice);
    fireEvent.click(within(question).getByRole("button", { name: "Don't answer" }));
    expect(decided).toEqual([]);
    expect((within(question).getByLabelText("Your answer") as HTMLInputElement).disabled).toBe(
      true,
    );
  });

  test("in Auto, the cards that wait follow the same order", async () => {
    proposed(
      [
        { ...write(0), auto: true, status: "done" },
        { tool: "cancel_run", summary: "Cancel the run." },
        { tool: "share_dashboard", summary: "Share the dashboard." },
      ],
      "auto",
    );
    await opened();
    onlyFirst("a2", ["a3"]);
  });

  test("another tab decided the first: read again, the second may be pressed", async () => {
    proposed([write(1), write(2)]);
    await opened();
    onlyFirst("a1", ["a2"]);
    const first = kept.actions[0] as Action;
    first.status = "done";
    act(() => invalidatePrefix(PATH));
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
  });
});

describe("a refused decision never locks the chat (#460)", () => {
  test("409 out of order: read again, the card waits after the one above, and nothing is stuck", async () => {
    proposed([write(1), write(2)]);
    await opened();
    // This tab believed the first was decided; the instance still has it waiting.
    const first = kept.actions[0] as Action;
    first.status = "done";
    act(() => invalidatePrefix(PATH));
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
    first.status = "pending";
    fireEvent.click(button("a2", "Do it"));
    await waitFor(() => expect(decided).toHaveLength(1));
    await waitFor(() =>
      expect(within(cardOf("a2")).getByText("After the one above.")).toBeTruthy(),
    );
    usable();
    onlyFirst("a1", ["a2"]);
    fireEvent.click(button("a1", "Do it"));
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
  });

  test("409 closed: the card is read again as it is now; the next one and the message box are as they were", async () => {
    proposed([write(1), write(2)]);
    await opened();
    answerNext = (action) => {
      action.status = "declined";
      action.decidedAt = new Date().toISOString();
      return json({ code: "action_closed", detail: "This was declined, so it was not done." }, 409);
    };
    fireEvent.click(button("a1", "Do it"));
    await within(cardOf("a1")).findByText(/^You declined/);
    usable();
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
  });

  test("403: the refusal is said on its card; the other card and the message box are as they were", async () => {
    proposed([write(1), write(2)]);
    await opened();
    answerNext = () =>
      json(
        {
          code: "forbidden",
          detail:
            "This needs the run:write permission, which you no longer hold here, so it was not done.",
        },
        403,
      );
    fireEvent.click(button("a1", "Do it"));
    await within(cardOf("a1")).findByText(/^Refused: This needs the run:write permission/);
    usable();
    // Still behind the first, which the instance keeps waiting.
    expect(within(cardOf("a2")).getByText("After the one above.")).toBeTruthy();
    // The focus stays with the card that says why.
    expect(document.activeElement).toBe(cardOf("a1"));
    fireEvent.change(composer(), { target: { value: "Leave them" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await within(panel()).findByText("All right.");
    expect(sent).toEqual(["Leave them"]);
  });

  test("a network failure: said on its card; Don't on it still sets it aside", async () => {
    proposed([write(1), write(2)]);
    await opened();
    answerNext = () => "offline";
    fireEvent.click(button("a1", "Do it"));
    await within(cardOf("a1")).findByText(
      "Refused: The instance could not be reached, so nothing was done.",
    );
    usable();
    expect(within(cardOf("a2")).getByText("After the one above.")).toBeTruthy();
    expect(within(cardOf("a1")).queryByRole("button", { name: "Do it" })).toBeNull();
    fireEvent.click(button("a1", "Don't"));
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
  });

  test("403 on the first of two: Do it is gone, Don't declines it, and the second wakes with the focus", async () => {
    proposed([write(1), write(2)]);
    await opened();
    answerNext = () =>
      json(
        {
          code: "forbidden",
          detail:
            "This needs the run:write permission, which you no longer hold here, so it was not done.",
        },
        403,
      );
    fireEvent.click(button("a1", "Do it"));
    await within(cardOf("a1")).findByText(/^Refused: This needs the run:write permission/);
    expect(within(cardOf("a1")).queryByRole("button", { name: "Do it" })).toBeNull();
    // The marker leads to it, not to the card behind it.
    fireEvent.click(within(panel()).getByRole("button", { name: "Waiting for you" }));
    expect(document.activeElement).toBe(cardOf("a1"));
    fireEvent.click(button("a1", "Don't"));
    await within(cardOf("a1")).findByText(/^You declined/);
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button("a2", "Do it")));
    expect(decided.map((one) => [one.action, one.body.decision])).toEqual([
      ["a1", "do"],
      ["a1", "decline"],
    ]);
    usable();
  });

  test("a question refused while it still waits can be left with Don't answer", async () => {
    proposed([
      {
        tool: "ask_person",
        summary: "Which one?",
        diff: { question: "Which one?", choices: ["A"] },
      },
      write(2),
    ]);
    await opened();
    answerNext = () => json({ code: "forbidden", detail: "You may no longer do this here." }, 403);
    fireEvent.click(button("a1", "A"));
    await waitFor(() => expect(cardOf("a1").getAttribute("data-confirmation")).toBe("refused"));
    fireEvent.click(button("a1", "Don't answer"));
    await waitFor(() => expect(button("a2", "Do it").getAttribute("aria-disabled")).toBeNull());
  });

  test("a refused Do it that carried a password keeps nothing of it", async () => {
    proposed([
      {
        tool: "set_up_binding",
        summary: "Bind the data source `erp`.",
        diff: {
          binding: {
            kind: "data_source",
            path: "erp",
            connector: "postgres",
            stored: false,
            keepsStored: false,
          },
        },
      },
      write(2),
    ]);
    await opened();
    answerNext = () =>
      json(
        {
          code: "forbidden",
          detail:
            "This needs the data_source:write permission, which you no longer hold here, so it was not done.",
        },
        403,
      );
    fireEvent.change(within(cardOf("a1")).getByLabelText("Password"), {
      target: { value: "s3cret-typed-here" },
    });
    fireEvent.click(button("a1", "Do it"));
    await within(cardOf("a1")).findByText(/^Refused:/);
    usable();
    expect(decided).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain("s3cret-typed-here");
    expect(JSON.stringify(sessionStorage)).not.toContain("s3cret-typed-here");
  });
});
