// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { countMessages } from "../assistant/AssistantPanel.tsx";
import { type AssistantAccess, useAssistantAccess } from "../assistant/access.ts";
import { knowReplies, resetReplies } from "../assistant/attention.ts";
import { type Conversation, type Message, resetChats, type Turn } from "../assistant/chat.ts";
import { show } from "../testing.tsx";
import { forgetHelp } from "./content.ts";
import { SideDock } from "./SideDock.tsx";
import {
  closeHelp,
  followHelp,
  getSlot,
  keepPlace,
  openAssistant,
  openHelp,
  openHelpFromChat,
  placeOf,
  resetHelp,
  showTab,
} from "./store.ts";

/** The documentation as it is built, read from the package the console ships. */
const DOCS = join(dirname(fileURLToPath(import.meta.url)), "../../../../packages/docs/dist");
const BASE = "/api/v1/tenants/t1/assistant";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let kept: Conversation;
let streamControl: ReadableStreamDefaultController<Uint8Array> | undefined;
const SIZES = { client: 300, scroll: 1000 };

function message(seq: number, role: Message["role"], text: string): Message {
  return {
    id: `m${seq}`,
    seq,
    role,
    parts: [{ type: "text", text }],
    stop: role === "assistant" ? "end" : null,
    stopMessage: null,
    createdAt: new Date().toISOString(),
  };
}

beforeEach(() => {
  kept = {
    id: "c1",
    title: "Reorders",
    workspace: null,
    messages: [
      message(1, "user", "How do tables work?"),
      message(2, "assistant", "Read [Concepts](?help=start/explanation/concepts) first."),
    ],
    actions: [],
  };
  streamControl = undefined;
  sessionStorage.clear();
  // The test engine gives no sizes: the scrolling regions are given some.
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-slot-scroll") ? SIZES.client : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-slot-scroll") ? SIZES.scroll : 0;
  });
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
    if (url === `${BASE}/conversations/c1` && method === "GET") {
      return json(structuredClone(kept));
    }
    if (url === `${BASE}/conversations/c1/messages` && method === "POST") {
      kept.messages.push(message(kept.messages.length + 1, "user", "More"));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streamControl = controller;
        },
      });
      return new Response(body, { status: 200 });
    }
    if (url.startsWith("/help/")) {
      try {
        const text = readFileSync(join(DOCS, url.replace(/^\/help\//, "")), "utf8");
        return {
          ok: true,
          status: 200,
          json: async () => JSON.parse(text),
          text: async () => text,
        };
      } catch {
        return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
      }
    }
    return json({ detail: "Not found" }, 404);
  });
});
afterEach(() => {
  cleanup();
  resetChats();
  resetHelp();
  forgetHelp();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const given: AssistantAccess = {
  may: true,
  state: { state: "ready" },
  loading: false,
  reload: async () => {},
};

function Screen({ ready = false }: { ready?: boolean }) {
  const read = useAssistantAccess("t1");
  const access = ready ? given : read;
  return <SideDock tenantId="t1" workspaceId="w1" assistant={access} />;
}

const log = () => document.querySelector('[data-slot-scroll="assistant"]') as HTMLElement;
const helpScroll = () => document.querySelector('[data-slot-scroll="help"]') as HTMLElement;
const tab = (name: "Help" | "Assistant") =>
  within(screen.getByRole("tablist", { name: "Beside the work" })).getByRole("tab", {
    name: new RegExp(`^${name}`),
  });
const pill = () => document.querySelector("[data-jump-latest]") as HTMLElement | null;

/** The person scrolls a region to `top`. */
function scrollTo(node: HTMLElement, top: number) {
  node.scrollTop = top;
  fireEvent.scroll(node);
}

async function chatOpen() {
  show(<Screen />);
  act(() => openAssistant("c1"));
  await within(screen.getByRole("log", { name: "Conversation" })).findByText("How do tables work?");
}

describe("the slot's keeping of places (#385): the store", () => {
  test("a page a chat led to is marked, and following inside the help keeps the mark", () => {
    openHelpFromChat("start/explanation/concepts");
    expect(getSlot()).toMatchObject({ open: true, tab: "help", fromChat: true });
    followHelp("start/explanation/other");
    expect(getSlot()).toMatchObject({ tab: "help", fromChat: true });
    openHelp("start/explanation/concepts");
    expect(getSlot().fromChat).toBe(false);
  });

  test("showing the assistant tab clears the way back", () => {
    openHelpFromChat("start/explanation/concepts");
    showTab("assistant");
    expect(getSlot()).toMatchObject({ tab: "assistant", fromChat: false });
  });

  test("resetting forgets every kept place", () => {
    keepPlace("assistant:c1", { top: 120, bottom: false });
    expect(placeOf("assistant:c1")).toEqual({ top: 120, bottom: false });
    resetHelp();
    expect(placeOf("assistant:c1")).toBeUndefined();
  });
});

describe("countMessages", () => {
  const turn = (over: Partial<Turn>): Turn => ({
    text: null,
    reply: "",
    tools: [],
    actions: [],
    phase: "streaming",
    before: 0,
    ...over,
  });

  test("counts what the person wrote and each reply with words, and a turn once it has something", () => {
    const empty: Message = { ...message(3, "assistant", ""), parts: [] };
    const some = [message(1, "user", "Q"), message(2, "assistant", "A"), empty];
    expect(countMessages(some, undefined)).toBe(2);
    expect(countMessages(some, turn({ text: "Next" }))).toBe(3);
    expect(countMessages(some, turn({ text: "Next", reply: "Words" }))).toBe(4);
    expect(countMessages([], turn({}))).toBe(0);
  });
});

describe("one scrolling region for each tab (#385)", () => {
  test("a tab's panel and the shell do not scroll: one region does, and the others are hidden", async () => {
    await chatOpen();
    const shell = document.querySelector("[data-slot-shell]") as HTMLElement;
    expect(shell.className).not.toContain("overflow-y-auto");
    for (const panel of document.querySelectorAll("[data-slot-tab]")) {
      expect(panel.className).not.toContain("overflow-y-auto");
    }
    const visible = () =>
      [...document.querySelectorAll("[data-slot-scroll]")].filter(
        (node) => !node.closest("[hidden]"),
      );
    expect(visible().map((node) => node.getAttribute("data-slot-scroll"))).toEqual(["assistant"]);
    fireEvent.click(tab("Help"));
    await waitFor(() => expect(helpScroll()).toBeTruthy());
    expect(visible().map((node) => node.getAttribute("data-slot-scroll"))).toEqual(["help"]);
    // Nothing between the shell and the region scrolls on its own.
    const above: string[] = [];
    for (let node = helpScroll().parentElement; node && node !== shell; node = node.parentElement) {
      above.push(node.className);
    }
    expect(above.some((names) => names.includes("overflow-y-auto"))).toBe(false);
  });
});

describe("each tab keeps its place (#385)", () => {
  test("the chat is where it was left after the Help tab, and after the slot is closed and opened", async () => {
    await chatOpen();
    // A chat opens at its end.
    await waitFor(() => expect(log().scrollTop).toBe(SIZES.scroll));
    scrollTo(log(), 150);
    expect(placeOf("chat c1")).toEqual({ top: 150, bottom: false });

    fireEvent.click(tab("Help"));
    await waitFor(() => expect(helpScroll()).toBeTruthy());
    fireEvent.click(tab("Assistant"));
    await waitFor(() => expect(log().scrollTop).toBe(150));

    act(() => closeHelp());
    await waitFor(() => expect(document.querySelector("[data-slot-shell]")).toBeNull());
    act(() => openAssistant("c1"));
    await within(screen.getByRole("log", { name: "Conversation" })).findByText(
      "How do tables work?",
    );
    await waitFor(() => expect(log().scrollTop).toBe(150));
  });

  test("a chat left at its end is at its end again", async () => {
    await chatOpen();
    await waitFor(() => expect(log().scrollTop).toBe(SIZES.scroll));
    scrollTo(log(), SIZES.scroll - SIZES.client);
    expect(placeOf("chat c1")?.bottom).toBe(true);
    fireEvent.click(tab("Help"));
    fireEvent.click(tab("Assistant"));
    await waitFor(() => expect(log().scrollTop).toBe(SIZES.scroll));
  });
});

describe("the pill over the conversation (#385)", () => {
  test("scrolled up, a reply that arrives is counted; at the end there is no pill", async () => {
    await chatOpen();
    await waitFor(() => expect(log().scrollTop).toBe(SIZES.scroll));
    expect(pill()).toBeNull();
    scrollTo(log(), 100);
    await waitFor(() => expect(pill()?.textContent).toBe("Jump to latest"));

    const box = screen.getByRole("textbox", { name: "Message the assistant" });
    fireEvent.change(box, { target: { value: "More" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(streamControl).toBeTruthy());
    // Sending takes the person to the end, where the reply is followed.
    await waitFor(() => expect(pill()).toBeNull());
    scrollTo(log(), 100);
    await waitFor(() => expect(pill()).toBeTruthy());
    const encoder = new TextEncoder();
    act(() =>
      streamControl?.enqueue(
        encoder.encode(`event: text\ndata: ${JSON.stringify({ delta: "Here" })}\n\n`),
      ),
    );
    await waitFor(() => expect(pill()?.textContent).toBe("1 new message"));
    // Back at the end: no pill.
    scrollTo(log(), SIZES.scroll - SIZES.client);
    await waitFor(() => expect(pill()).toBeNull());
  });
});

describe("sending from a chat read up (#642)", () => {
  test("the move to the end, said after what was sent has grown the chat, still follows the reply", async () => {
    await chatOpen();
    await waitFor(() => expect(log().scrollTop).toBe(SIZES.scroll));
    scrollTo(log(), 100);
    await waitFor(() => expect(pill()).toBeTruthy());

    const box = screen.getByRole("textbox", { name: "Message the assistant" });
    fireEvent.change(box, { target: { value: "More" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(streamControl).toBeTruthy());
    expect(log().scrollTop).toBe(SIZES.scroll);
    // The browser says the scroll at its next frame, by when the message sent has made the chat
    // longer: the chat is short of its end, and is still following.
    SIZES.scroll += 500;
    try {
      fireEvent.scroll(log());
      expect(placeOf("chat c1")?.bottom).toBe(true);
      await waitFor(() => expect(pill()).toBeNull());
      // A scroll up by the person still lets go.
      scrollTo(log(), 400);
      expect(placeOf("chat c1")).toEqual({ top: 400, bottom: false });
      await waitFor(() => expect(pill()).toBeTruthy());
    } finally {
      SIZES.scroll -= 500;
    }
  });
});

describe("a help link in a reply (#385)", () => {
  test("opens the page in Help with the way back, and Back to chat shows the chat again", async () => {
    await chatOpen();
    fireEvent.click(await screen.findByRole("link", { name: "Concepts" }));
    expect(getSlot()).toMatchObject({ tab: "help", fromChat: true });
    const banner = await waitFor(() => {
      const found = document.querySelector("[data-help-from-chat]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(banner.textContent).toContain("Opened from your chat");
    fireEvent.click(within(banner).getByRole("button", { name: "Back to chat" }));
    expect(getSlot()).toMatchObject({ tab: "assistant", fromChat: false });
    expect(screen.getByRole("log", { name: "Conversation" })).toBeTruthy();
    expect(document.querySelector("[data-help-from-chat]")).toBeNull();
  });
});

describe("the dot on the Assistant tab (#385, #725)", () => {
  test("shows while a reply is ready or waits unseen and Help shows, not while one is written", () => {
    show(<Screen ready />);
    act(() => openHelp());
    act(() => knowReplies("t1", [{ id: "c9", title: "Older", state: "writing" }]));
    expect(document.querySelector("[data-reply-dot]")).toBeNull();
    act(() => knowReplies("t1", [{ id: "c9", title: "Older", state: "ready" }]));
    const dot = tab("Assistant").querySelector("[data-reply-dot]");
    expect(dot?.getAttribute("data-reply-dot")).toBe("ready");
    expect(tab("Assistant").textContent).toContain("(a reply is ready)");
    act(() => knowReplies("t1", [{ id: "c9", title: "Older", state: "waiting" }]));
    expect(tab("Assistant").textContent).toContain("(waiting for you)");
    // The tab shown carries none: the chat it shows says the rest.
    fireEvent.click(tab("Assistant"));
    expect(document.querySelector("[data-reply-dot]")).toBeNull();
    act(() => resetReplies());
  });
});

describe("the tablist's keys (#385)", () => {
  test("arrows, Home and End move the selected tab, and focus stays on the tab", () => {
    show(<Screen ready />);
    // Both tabs have been shown: the assistant's panel takes focus to its composer when it first mounts.
    act(() => openAssistant(null));
    act(() => openHelp());
    tab("Help").focus();
    const list = screen.getByRole("tablist", { name: "Beside the work" });
    fireEvent.keyDown(tab("Help"), { key: "ArrowRight" });
    expect(getSlot().tab).toBe("assistant");
    expect(document.activeElement).toBe(tab("Assistant"));
    fireEvent.keyDown(tab("Assistant"), { key: "ArrowRight" });
    expect(getSlot().tab).toBe("help");
    expect(document.activeElement).toBe(tab("Help"));
    fireEvent.keyDown(tab("Help"), { key: "ArrowLeft" });
    expect(getSlot().tab).toBe("assistant");
    fireEvent.keyDown(list, { key: "Home" });
    expect(getSlot().tab).toBe("help");
    expect(document.activeElement).toBe(tab("Help"));
    fireEvent.keyDown(list, { key: "End" });
    expect(getSlot().tab).toBe("assistant");
    expect(document.activeElement).toBe(tab("Assistant"));
    expect(tab("Assistant").getAttribute("aria-selected")).toBe("true");
    expect(tab("Assistant").tabIndex).toBe(0);
    expect(tab("Help").tabIndex).toBe(-1);
  });
});
