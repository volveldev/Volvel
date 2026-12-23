// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SideDock } from "../help/SideDock.tsx";
import { openAssistant, resetHelp, setSectionTopic } from "../help/store.ts";
import { useProposalApplier } from "../kit/proposals.tsx";
import { show } from "../testing.tsx";
import { useAssistantAccess } from "./access.ts";
import { useAssistantInAddress } from "./address.ts";
import { type Conversation, type Message, resetChats, type StopReason } from "./chat.ts";
import { ReplyText, repairStreaming } from "./Reply.tsx";

const BASE = "/api/v1/tenants/t1/assistant";

let state: Record<string, unknown>;
let kept: Conversation | undefined;
/** How the next message is answered: a stream the test writes, or a refusal. */
let refusal: { status: number; code: string; detail: string } | "network" | undefined;
let posts: { url: string; body: Record<string, unknown> }[];
let stream: {
  push: (event: string, data: unknown) => void;
  end: () => void;
  drop: () => void;
} | null;
let onAbort: (() => void) | undefined;
/** What the instance answers Stop with, on the reply's stream. */
let onStop: (() => void) | undefined;
/** The rest of a reply, for the console to read again after its stream dropped (#725). */
let again: [string, unknown][] | undefined;
/** Whether the instance found a reply to stop. */
let asked = true;
/** What Stop comes to, when it does not reach the instance or is refused. */
let stopFails: "network" | { status: number; code: string; detail: string } | undefined;
/** Holds the answer to Stop back, until the test lets it come. */
let stopWaits: Promise<void> | undefined;
/** Whether the conversation cannot be read, because the network is gone. */
let unreachable = false;
/** Whether the reply's stream was aborted from the console. */
let aborted = false;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let seq = 0;
function keep(role: Message["role"], text: string, stop: StopReason | null = null, words = "") {
  if (!kept) throw new Error("no conversation");
  seq += 1;
  kept.messages.push({
    id: `m${seq}`,
    seq,
    role,
    parts: text ? [{ type: "text", text }] : [],
    stop,
    stopMessage: words || null,
    createdAt: new Date().toISOString(),
  });
}

beforeEach(() => {
  state = { state: "ready" };
  kept = undefined;
  refusal = undefined;
  posts = [];
  stream = null;
  onAbort = undefined;
  onStop = undefined;
  stopWaits = undefined;
  stopFails = undefined;
  unreachable = false;
  asked = true;
  again = undefined;
  aborted = false;
  seq = 0;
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
    if (url === `${BASE}/conversations` && method === "POST") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      kept = { id: "c1", title: null, workspace: null, messages: [], actions: [] };
      return json(kept, 201);
    }
    if (url === `${BASE}/conversations/c1` && method === "GET") {
      if (unreachable) throw new TypeError("Failed to fetch");
      return kept ? json(structuredClone(kept)) : json({ detail: "Gone." }, 404);
    }
    if (url === `${BASE}/conversations/c1/messages` && method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body });
      if (refusal === "network") throw new TypeError("Failed to fetch");
      if (refusal) return json(refusal, refusal.status);
      keep("user", String(body.text));
      const encoder = new TextEncoder();
      let control!: ReadableStreamDefaultController<Uint8Array>;
      const body$ = new ReadableStream<Uint8Array>({
        start(controller) {
          control = controller;
        },
      });
      init.signal?.addEventListener("abort", () => {
        aborted = true;
        onAbort?.();
        control.error(new DOMException("Aborted", "AbortError"));
      });
      stream = {
        push: (event, data) =>
          control.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
        end: () => control.close(),
        drop: () => control.error(new TypeError("network")),
      };
      return new Response(body$, { status: 200 });
    }
    if (url.startsWith(`${BASE}/conversations/c1/reply?after=`) && method === "GET") {
      // The reply read again, from the last event read (#725).
      posts.push({ url, body: {} });
      if (!again) return json({ code: "no_reply", detail: "No reply." }, 404);
      const encoder = new TextEncoder();
      const events = again;
      again = undefined;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const [event, data] of events) {
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
              );
            }
            controller.close();
          },
        }),
        { status: 200 },
      );
    }
    if (url === `${BASE}/conversations/c1/stop` && method === "POST") {
      // Stop is told to the instance while the reply is still open (#359), and the instance ends
      // the reply on its stream (#725).
      const named = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body: { open: stream !== undefined && !aborted, ...named } });
      await stopWaits;
      if (stopFails === "network") throw new TypeError("Failed to fetch");
      if (stopFails) return json(stopFails, stopFails.status);
      onStop?.();
      return json({ asked });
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
  useAssistantInAddress("t1");
  return <SideDock tenantId="t1" workspaceId="w1" assistant={access} />;
}

const panel = () => screen.getByRole("complementary", { name: "Assistant" });
const composer = () =>
  within(panel()).getByRole("textbox", { name: "Message the assistant" }) as HTMLTextAreaElement;

async function opened() {
  show(<Screen />);
  act(() => openAssistant(null));
  return within(panel()).findByRole("textbox", { name: "Message the assistant" });
}

async function ask(text: string) {
  const box = await opened();
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(stream ?? refusal).toBeTruthy());
}

/** The control plane's end of a reply: kept, then said. */
function finish(text: string, stop: StopReason = "end", words = "") {
  act(() => {
    keep("assistant", text, stop, words);
    stream?.push("saved", { messageId: `m${seq}` });
    stream?.push("stop", { reason: stop, message: words });
    stream?.end();
  });
}

describe("a reply streams in (#268)", () => {
  test("Enter sends; the chat is made, the screen's context goes with the message, and the reply is written as it arrives", async () => {
    act(() => setSectionTopic("flows"));
    await ask("What does this flow do?");
    expect(posts[0]).toEqual({ url: `${BASE}/conversations`, body: { workspaceId: "w1" } });
    const sent = posts[1]?.body as { text: string; context: Record<string, unknown> };
    expect(sent.text).toBe("What does this flow do?");
    expect(sent.context.path).toBe(location.pathname);
    expect(sent.context.topic).toBe("flows");
    // The composer is cleared and Send is Stop while it streams.
    expect(composer().value).toBe("");
    expect(within(panel()).getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(within(panel()).getByText("Thinking…")).toBeTruthy();
    act(() => stream?.push("text", { delta: "It **reorders" }));
    // An unclosed ** is drawn as it will end, not as raw marks.
    const strong = await within(panel()).findByText("reorders");
    expect(strong.tagName).toBe("STRONG");
    expect(panel().textContent).not.toContain("**");
    act(() => stream?.push("text", { delta: "** stock." }));
    finish("It **reorders** stock.");
    await waitFor(() => expect(within(panel()).getByRole("button", { name: "Send" })).toBeTruthy());
    expect(within(panel()).getAllByText("reorders")).toHaveLength(1);
    expect(location.search).toBe("?assistant=c1");
  });

  test("#1056: words typed while a new chat is made stay in the box, and are not in the next new chat", async () => {
    const before = globalThis.fetch;
    let made: (() => void) | undefined;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
      if (init?.method === "POST" && address.endsWith("/conversations"))
        await new Promise<void>((done) => (made = done));
      return before(address, init);
    });
    const box = await opened();
    fireEvent.change(box, { target: { value: "First question" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(made).toBeTruthy());
    fireEvent.change(composer(), { target: { value: "And one more thing" } });
    await act(async () => made?.());
    await waitFor(() => expect(location.search).toBe("?assistant=c1"));
    expect(composer().value).toBe("And one more thing");
    act(() => openAssistant(null));
    fireEvent.click(within(panel()).getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(composer().value).toBe(""));
  });

  /** Making a chat waits until it is let go, or refused. */
  const slowChat = () => {
    const before = globalThis.fetch;
    const made: ((refused?: boolean) => void)[] = [];
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
      if (init?.method === "POST" && address.endsWith("/conversations")) {
        const refused = await new Promise<boolean | undefined>((done) => made.push(done));
        if (refused) return json({ detail: "No chat was made." }, 500);
      }
      return before(address, init);
    });
    return made;
  };
  const letGo = (made: ((refused?: boolean) => void)[], refused = false) =>
    act(async () => {
      for (const go of made) go(refused);
    });
  const enter = (words: string) => {
    fireEvent.change(composer(), { target: { value: words } });
    fireEvent.keyDown(composer(), { key: "Enter" });
  };

  test("#1166: a second message sent before the new chat is made waits in the box, and one chat is made", async () => {
    const made = slowChat();
    await opened();
    enter("First question");
    await waitFor(() => expect(made).toHaveLength(1));
    // The first message is on screen while its chat is made.
    expect(within(panel()).getByText("First question")).toBeTruthy();
    enter("Second question");
    const send = within(panel()).getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    within(panel()).getByText(/When it has started, you can send this one/);
    expect(composer().value).toBe("Second question");
    await letGo(made);
    await waitFor(() => expect(location.search).toBe("?assistant=c1"));
    expect(made).toHaveLength(1);
    expect(composer().value).toBe("Second question");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.map((one) => one.body.text)).toEqual([undefined, "First question"]);
    expect(posts[0]?.body).toEqual({ workspaceId: "w1" });
    finish("An answer.");
    await within(panel()).findByRole("button", { name: "Send" });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await waitFor(() => expect(posts.at(-1)?.body.text).toBe("Second question"));
    expect(posts.at(-1)?.url).toBe(`${BASE}/conversations/c1/messages`);
  });

  test("#1166: when the chat cannot be made, both messages are in the box", async () => {
    const made = slowChat();
    await opened();
    enter("First question");
    await waitFor(() => expect(made).toHaveLength(1));
    enter("Second question");
    await letGo(made, true);
    await waitFor(() => expect(composer().value).toBe("First question\n\nSecond question"));
    const send = within(panel()).getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  test("#1166: a first message that the new chat refuses goes back to that chat, not the next one", async () => {
    refusal = { status: 429, code: "busy", detail: "Busy." };
    await opened();
    enter("First question");
    await waitFor(() => expect(location.search).toBe("?assistant=c1"));
    await waitFor(() => expect(composer().value).toBe("First question"));
    fireEvent.click(within(panel()).getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(composer().value).toBe(""));
  });

  test("#1166: another chat opened while the new one is made stays open", async () => {
    const made = slowChat();
    await opened();
    enter("First question");
    await waitFor(() => expect(made).toHaveLength(1));
    act(() => openAssistant("c9"));
    await letGo(made);
    await waitFor(() => expect(posts.at(-1)?.body.text).toBe("First question"));
    expect(location.search).toBe("?assistant=c9");
  });

  test("a read that asks a worker says so while it waits, then says what it did (#601, POLISH-001)", async () => {
    await ask("What changed in the lab results?");
    act(() =>
      stream?.push("tool", {
        id: "call_1",
        name: "list_tables",
        phase: "running",
        summary: "Using list_tables…",
        words: 'Asking a worker of the "clinic" pool to read the data source `lab`…',
      }),
    );
    const line = await within(panel()).findByText(/Asking a worker of the "clinic" pool/);
    expect(line.closest("[data-tool]")?.textContent).toContain("Running: ");
    act(() =>
      stream?.push("tool", {
        id: "call_1",
        name: "list_tables",
        phase: "done",
        summary: "Used list_tables.",
      }),
    );
    await waitFor(() => expect(panel().textContent).not.toContain("Asking a worker"));
    expect(panel().textContent).toContain("Listed the tables");
  });

  test("the reply is said to a screen reader a paragraph at a time, and the log itself is quiet", async () => {
    await ask("Tell me");
    const log = within(panel()).getByRole("log", { name: "Conversation" });
    expect(log.getAttribute("aria-live")).toBe("off");
    const polite = panel().querySelector('[aria-live="polite"]') as HTMLElement;
    act(() => stream?.push("text", { delta: "First para" }));
    act(() => stream?.push("text", { delta: "graph." }));
    expect(polite.textContent).toBe("");
    act(() => stream?.push("text", { delta: "\n\nSecond" }));
    await waitFor(() => expect(polite.textContent).toBe("First paragraph."));
  });

  test("Stop ends the reply: what arrived stays, marked Stopped, and the composer is ready again", async () => {
    onStop = () => setTimeout(() => finish("Half of it", "stopped"));
    await ask("Go on and on");
    act(() => stream?.push("text", { delta: "Half of it" }));
    const log = within(panel()).getByRole("log", { name: "Conversation" });
    await within(log).findByText("Half of it");
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    await within(panel()).findByText(/^Stopped\. What was written so far is kept/);
    await waitFor(() => expect(within(panel()).getByRole("button", { name: "Send" })).toBeTruthy());
    expect(within(log).getByText("Half of it")).toBeTruthy();
    expect(document.activeElement).toBe(composer());
    // The instance was told, and ended the reply on its stream, which the console did not cut (#725).
    expect(posts.filter((one) => one.url.endsWith("/c1/stop"))).toEqual([
      { url: `${BASE}/conversations/c1/stop`, body: { open: true } },
    ]);
    expect(aborted).toBe(false);
  });

  test.each([
    {
      why: "did not reach the instance",
      fails: "network" as const,
      line: "Stop did not reach the instance, so the reply goes on. Press Stop to try again.",
    },
    {
      why: "was refused",
      fails: { status: 429, code: "rate_limited", detail: "Too many requests. Wait a minute." },
      line: "The reply was not stopped. Too many requests. Wait a minute.",
    },
  ])("a Stop that $why is said, and pressed again it stops the reply", async ({ fails, line }) => {
    stopFails = fails;
    onStop = () => setTimeout(() => finish("Half of it", "stopped", "Stopped. Kept."));
    await ask("Go on and on");
    act(() => stream?.push("text", { delta: "Half of it" }));
    await within(panel()).findByText("Half of it");
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    expect((await within(panel()).findByRole("alert")).textContent).toBe(line);
    // The reply goes on, and nothing says that it stopped.
    act(() => stream?.push("text", { delta: ", and more" }));
    await within(panel()).findByText("Half of it, and more");
    expect(panel().textContent).not.toContain("Stopped");
    expect(aborted).toBe(false);
    stopFails = undefined;
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    await within(panel()).findByText("Stopped. Kept.");
    expect(within(panel()).queryByRole("alert")).toBeNull();
    await waitFor(() => expect(within(panel()).getByRole("button", { name: "Send" })).toBeTruthy());
  });

  test("a Stop before the instance took the message says so, and can be pressed again", async () => {
    await ask("Go on and on");
    asked = false;
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    expect((await within(panel()).findByRole("alert")).textContent).toBe(
      "The reply has not started yet, so it was not stopped. Press Stop to try again.",
    );
    asked = true;
    onStop = () => setTimeout(() => finish("", "stopped", "Stopped. Kept."));
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    await within(panel()).findByText("Stopped. Kept.");
  });

  test("a Stop for a reply that has ended does not say that it stops one", async () => {
    await ask("Go on and on");
    act(() => stream?.push("reply", { id: "r1" }));
    act(() => stream?.push("text", { delta: "Half" }));
    await within(panel()).findByText("Half");
    asked = false;
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(posts.some((one) => one.url.endsWith("/stop"))).toBe(true));
    await waitFor(() => expect(panel().textContent).not.toContain("Stopping the reply"));
    expect(within(panel()).queryByRole("alert")).toBeNull();
  });

  test("a second press on Stop does not send the message that is written", async () => {
    onStop = () => setTimeout(() => finish("Half", "stopped", "Stopped. Kept."));
    await ask("Go on and on");
    act(() => stream?.push("text", { delta: "Half" }));
    await within(panel()).findByText("Half");
    fireEvent.change(composer(), { target: { value: "Next" } });
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    const sent = () => posts.filter((one) => one.url.endsWith("/messages")).length;
    const send = await within(panel()).findByRole<HTMLButtonElement>("button", { name: "Send" });
    fireEvent.click(send);
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(sent()).toBe(1);
    expect(composer().value).toBe("Next");
    // A moment later it is sent as ever.
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(sent()).toBe(2));
  });

  test("a double-click on Send does not stop the reply it asks for, and one press on Stop does", async () => {
    await ask("Go on and on");
    const stop = () => within(panel()).getByRole("button", { name: "Stop" });
    const asks = () => posts.filter((one) => one.url.endsWith("/stop")).length;
    fireEvent.click(stop(), { detail: 2 });
    // Long enough for a request to be made.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(asks()).toBe(0);
    fireEvent.click(stop(), { detail: 1 });
    await waitFor(() => expect(asks()).toBe(1));
  });

  test("Stop names the reply that it is for, and not the one before it", async () => {
    await ask("Go on and on");
    act(() => stream?.push("reply", { id: "r1" }));
    act(() => stream?.push("text", { delta: "Half" }));
    await within(panel()).findByText("Half");
    const stop = () => fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    const stops = () =>
      posts.filter((one) => one.url.endsWith("/stop")).map((one) => one.body.reply);
    stop();
    await waitFor(() => expect(stops()).toEqual(["r1"]));
    finish("Half", "stopped", "Stopped. Kept.");
    const send = await within(panel()).findByRole<HTMLButtonElement>("button", { name: "Send" });
    await waitFor(() => expect(send.disabled || composer().value === "").toBe(true));
    stream = null;
    fireEvent.change(composer(), { target: { value: "Next" } });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(stream).toBeTruthy());
    // The next reply has not said its ID yet.
    stop();
    await waitFor(() => expect(stops()).toEqual(["r1", undefined]));
  });

  test.each([
    ["has said its ID", "r1"],
    ["has not said its ID", undefined],
  ])(
    "a Stop that fails after the next reply began says nothing there (the first %s)",
    async (_, id) => {
      stopFails = "network";
      let fail = () => {};
      stopWaits = new Promise((resolve) => {
        fail = resolve;
      });
      await ask("Go on and on");
      if (id) act(() => stream?.push("reply", { id }));
      act(() => stream?.push("text", { delta: "Half" }));
      await within(panel()).findByText("Half");
      fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
      await within(panel()).findByText(/^Stopping the reply\./);
      // It ends by itself, and the next one begins, before the request for Stop fails.
      finish("Half and the rest");
      const send = await within(panel()).findByRole<HTMLButtonElement>("button", { name: "Send" });
      stream = null;
      fireEvent.change(composer(), { target: { value: "Next" } });
      await waitFor(() => expect(send.disabled).toBe(false));
      fireEvent.click(send);
      await waitFor(() => expect(stream).toBeTruthy());
      act(() => stream?.push("reply", { id: "r2" }));
      act(() => stream?.push("text", { delta: "Another answer" }));
      await within(panel()).findByText("Another answer");
      await act(async () => {
        fail();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(within(panel()).queryByRole("alert")).toBeNull();
      expect(panel().textContent).not.toContain("Stop did not reach the instance");
      expect(within(panel()).getByRole("button", { name: "Stop" })).toBeTruthy();
    },
  );

  test("a Stop that was taken, and then no line: the reply is not shown as ended until the instance says so", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await ask("Go on and on");
      act(() => stream?.push("text", { delta: "Half" }));
      await within(panel()).findByText("Half");
      fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
      await within(panel()).findByText(/^Stopping the reply\./);
      unreachable = true;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(aborted).toBe(true);
      expect(within(panel()).getByRole("button", { name: "Stop" })).toBeTruthy();
      expect(within(panel()).getByText("Half")).toBeTruthy();
      expect(panel().textContent).toContain("Stopping the reply.");
      unreachable = false;
      keep("assistant", "Half", "stopped", "Stopped. Kept.");
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await within(panel()).findByText("Stopped. Kept.");
    } finally {
      vi.useRealTimers();
    }
  });

  test("Stop says that it is on its way until the instance ends the reply", async () => {
    await ask("Go on and on");
    act(() => stream?.push("text", { delta: "Half" }));
    await within(panel()).findByText("Half");
    fireEvent.click(within(panel()).getByRole("button", { name: "Stop" }));
    await within(panel()).findByText(/^Stopping the reply\./);
    expect(panel().textContent).not.toContain("Stopped");
    finish("Half", "stopped", "Stopped. Kept.");
    await within(panel()).findByText("Stopped. Kept.");
    await waitFor(() => expect(panel().textContent).not.toContain("Stopping the reply"));
  });

  test("a dropped connection reads the reply again from where it was, and it streams on (#725)", async () => {
    await ask("Go on and on");
    act(() => stream?.push("text", { delta: "Part" }));
    await within(panel()).findByText("Part");
    again = [
      ["text", { delta: ", and the rest." }],
      ["saved", { messageId: "m9" }],
      ["stop", { reason: "end", message: "" }],
    ];
    act(() => keep("assistant", "Part, and the rest.", "end"));
    act(() => stream?.drop());
    await within(panel()).findByText("Part, and the rest.", {}, { timeout: 5000 });
    expect(posts.some((one) => one.url.endsWith("/reply?after=0"))).toBe(true);
    expect(posts.some((one) => one.url.endsWith("/stop"))).toBe(false);
  });

  test("a reply still written on the instance is read again when its chat opens, as after a reload (#725)", async () => {
    kept = {
      id: "c1",
      title: "Stock",
      workspace: null,
      messages: [],
      actions: [],
      replying: true,
      turnFromSeq: 0,
    };
    keep("user", "What does this flow do?");
    again = [
      ["text", { delta: "It reorders stock." }],
      ["saved", { messageId: "m2" }],
      ["stop", { reason: "end", message: "" }],
    ];
    show(<Screen />);
    act(() => openAssistant("c1"));
    await within(panel()).findByText("It reorders stock.");
    // The person's message is drawn once, before the reply.
    expect(within(panel()).getAllByText("What does this flow do?")).toHaveLength(1);
    expect(posts.some((one) => one.url.endsWith("/reply?after=0"))).toBe(true);
  });

  test("New chat during a reply leaves it running in its own chat (#725)", async () => {
    await ask("Go on and on");
    act(() => stream?.push("text", { delta: "Part" }));
    await within(panel()).findByText("Part");
    fireEvent.click(within(panel()).getByRole("button", { name: "New chat" }));
    await within(panel()).findByText("Ask about this screen or the product");
    expect(posts.some((one) => one.url.endsWith("/stop"))).toBe(false);
    expect(aborted).toBe(false);
    // Back in it, the reply is where it got to, still being written.
    act(() => openAssistant("c1"));
    await within(panel()).findByText("Part");
    expect(within(panel()).getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  test("a reply the instance lost says so, not Stopped, and offers Continue (#725)", async () => {
    await ask("Go on and on");
    act(() => stream?.push("text", { delta: "Part" }));
    await within(panel()).findByText("Part");
    act(() => keep("assistant", "Part", "cut_off"));
    act(() => {
      stream?.push("saved", { messageId: `m${seq}` });
      stream?.push("stop", { reason: "cut_off", message: "" });
      stream?.end();
    });
    await within(panel()).findByText(/^Cut off: the instance stopped while it wrote this reply\./);
    expect(within(panel()).queryByText(/^Stopped\./)).toBeNull();
    expect(within(panel()).getByRole("button", { name: "Continue" })).toBeTruthy();
  });

  test("a dropped connection says Reconnecting while the conversation is read again, until the reply is kept", async () => {
    await ask("Anything");
    act(() => stream?.push("text", { delta: "Part" }));
    await within(panel()).findByText("Part");
    act(() => stream?.drop());
    await within(panel()).findByText("Reconnecting…");
    act(() => keep("assistant", "Part, and the rest.", "stopped"));
    await within(panel()).findByText("Part, and the rest.", {}, { timeout: 5000 });
    expect(within(panel()).queryByText("Reconnecting…")).toBeNull();
  });
});

describe("what a failure says, with the typed words kept (POLISH-001, -009, -012)", () => {
  const refused = async (answer: NonNullable<typeof refusal>) => {
    refusal = answer;
    await ask("Keep these words");
  };

  test("rate limited, busy and offline: the line says why, and the words are back in the composer", async () => {
    await refused({
      status: 429,
      code: "too_many_streams",
      detail: "The assistant writes at most 2 replies at once for one person.",
    });
    await within(panel()).findByText(/at most 2 replies at once/);
    expect(composer().value).toBe("Keep these words");
    cleanup();
    resetChats();
    // Another chat, which has the first one's ID here: its box starts empty.
    sessionStorage.clear();
    await refused("network");
    await within(panel()).findByText(/Your message is kept/);
    expect(composer().value).toBe("Keep these words");
  });

  test("over the monthly cap: the line says when it starts again, and there is no composer", async () => {
    // The instance's words, which it says during a reply too.
    await refused({
      status: 429,
      code: "cap_reached",
      detail:
        "Stopped for this month: this tenant has used its monthly cap of tokens. The assistant starts again on 2027-01-01 (UTC), or when a tenant admin raises the cap under Governance › AI assistant.",
    });
    await within(panel()).findByText(/^Stopped for this month: .* starts again on 2027-01-01/);
    expect(within(panel()).queryByRole("textbox", { name: "Message the assistant" })).toBeNull();
    // The words are kept for the conversation, for when it can be sent.
    expect(sessionStorage.getItem("vx.assistant.draft:t1:c1")).toBe("Keep these words");
  });

  test("access taken away while it was open: the no-permission line, and the composer is gone", async () => {
    await refused({
      status: 403,
      code: "forbidden",
      detail: "This needs the assistant:write permission.",
    });
    await within(panel()).findByText(
      "You don't have the assistant. A tenant admin can give it to you.",
    );
    expect(within(panel()).queryByRole("textbox")).toBeNull();
  });

  test("a deleted conversation says so, and offers a new chat", async () => {
    kept = undefined;
    show(<Screen />);
    act(() => openAssistant("c1"));
    await within(panel()).findByText("This conversation was deleted or is not yours.");
    fireEvent.click(within(panel()).getByRole("button", { name: "Start a new chat" }));
    await within(panel()).findByText("Ask about this screen or the product");
  });
});

describe("the assistant's states, from what the instance says (#260)", () => {
  test("past the monthly cap, the cap's line takes the place of the box as the panel opens", async () => {
    const words = "Stopped for this month: the assistant starts again on 2027-01-01 (UTC).";
    expect((await blocked({ state: "ready", auto: true, capped: words })).textContent).toBe(words);
    expect(within(panel()).queryByRole("textbox", { name: "Message the assistant" })).toBeNull();
  });

  const blocked = async (answer: Record<string, unknown>) => {
    state = answer;
    show(<Screen />);
    act(() => openAssistant(null));
    return (await within(panel()).findByText(
      (_, node) => node?.hasAttribute("data-assistant-blocked") ?? false,
    )) as HTMLElement;
  };

  test("off for the tenant, and off by the operator", async () => {
    expect((await blocked({ state: "off", offBy: "tenant" })).textContent).toBe(
      "The assistant is turned off for this tenant. A tenant admin can turn it on under Governance › AI assistant.",
    );
    cleanup();
    expect((await blocked({ state: "off", offBy: "operator" })).textContent).toBe(
      "An operator of this instance turned the assistant off for this tenant. Only an operator can turn it on again.",
    );
    cleanup();
    expect((await blocked({ state: "off", offBy: "instance" })).textContent).toBe(
      "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF. Only an operator can turn it on again.",
    );
  });

  test("not set up: the words lead to the settings for one who may change them", async () => {
    const line = await blocked({ state: "not_set_up" });
    expect(line.textContent).toBe(
      "The assistant isn't set up for this tenant. A tenant admin can set it up in AI assistant under Governance.",
    );
    expect(within(line).getByRole("link", { name: "AI assistant" }).getAttribute("href")).toBe(
      "/t/t1/assistant",
    );
  });

  test("reached by a link without the permission: the line, and no chat", async () => {
    state = { state: "no_permission" };
    history.replaceState(null, "", "/t/t1/workspaces/w1/flows?assistant=");
    show(<Screen />);
    const line = await within(
      await screen.findByRole("complementary", { name: "Assistant" }),
    ).findByText("You don't have the assistant. A tenant admin can give it to you.");
    expect(line).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Message the assistant" })).toBeNull();
  });
});

describe("a kept conversation", () => {
  const withMessages = (...messages: [Message["role"], string, StopReason | null, string?][]) => {
    kept = { id: "c1", title: "Reorders", workspace: null, messages: [], actions: [] };
    for (const [role, text, stop, words] of messages) keep(role, text, stop, words);
  };

  test("each way a reply can end is drawn in its words, and a cut reply offers Continue", async () => {
    withMessages(
      ["user", "One", null],
      ["assistant", "Cut", "length"],
      ["user", "Two", null],
      ["assistant", "", "refusal", "Claude declined to answer this. Ask in other words."],
      ["user", "Three", null],
      ["assistant", "", "rate_limited", "Anthropic is limiting requests. Try again in a minute."],
      ["user", "Four", null],
      ["assistant", "Half", "length"],
    );
    show(<Screen />);
    act(() => openAssistant("c1"));
    await within(panel()).findByRole("heading", { name: "Reorders" });
    expect(
      within(panel()).getAllByText(/^The reply reached the most the model may write at once/),
    ).toHaveLength(2);
    expect(within(panel()).getByText(/Claude declined to answer this/)).toBeTruthy();
    expect(within(panel()).getByText(/Anthropic is limiting requests/)).toBeTruthy();
    // Continue is offered on the last reply alone, and sends.
    const more = within(panel()).getAllByRole("button", { name: "Continue" });
    expect(more).toHaveLength(1);
    fireEvent.click(more[0] as HTMLElement);
    await waitFor(() => expect(posts.at(-1)?.body.text).toBe("Continue"));
  });

  test("a reload opens the same conversation, with the words not yet sent", async () => {
    withMessages(["user", "Hello", null], ["assistant", "Hi.", "end"]);
    history.replaceState(null, "", "/t/t1/workspaces/w1/flows?assistant=c1");
    show(<Screen />);
    const box = await within(
      await screen.findByRole("complementary", { name: "Assistant" }),
    ).findByRole("textbox", { name: "Message the assistant" });
    await within(panel()).findByText("Hi.");
    fireEvent.change(box, { target: { value: "Half typed" } });
    cleanup();
    resetHelp();
    show(<Screen />);
    await within(await screen.findByRole("complementary", { name: "Assistant" })).findByText("Hi.");
    expect(composer().value).toBe("Half typed");
  });

  test("a link that leaves the instance is marked, a picture is not loaded, and HTML is words", async () => {
    withMessages([
      "assistant",
      "See [the vendor](https://example.com) and [runs](/t/t1/runs) ![chart](https://example.com/x.png) <b>bold</b>",
      "end",
    ]);
    show(<Screen />);
    act(() => openAssistant("c1"));
    const away = await within(panel()).findByRole("link", { name: /the vendor/ });
    expect(away.getAttribute("target")).toBe("_blank");
    expect(away.textContent).toContain("(opens another site)");
    expect(within(panel()).getByRole("link", { name: "runs" }).getAttribute("target")).toBeNull();
    expect(panel().querySelector("img")).toBeNull();
    expect(panel().querySelector("b")).toBeNull();
    expect(panel().textContent).toContain("<b>bold</b>");
  });
});

describe("the streaming text's repair (#289)", () => {
  test("closes an unclosed emphasis, inline code and a code fence", () => {
    expect(repairStreaming("It **reorders")).toBe("It **reorders**");
    expect(repairStreaming("Run `orders/sync")).toBe("Run `orders/sync`");
  });

  test("a fence still open is drawn as code, with no marks", () => {
    show(<ReplyText text={"Like this:\n\n```ts\nconst a = **1"} streaming />);
    const code = document.querySelector("pre code") as HTMLElement;
    expect(code.textContent).toContain("const a = **1");
    expect(document.body.textContent).not.toContain("```");
  });

  test("a half-written link is its words alone, so no half address is ever a link", () => {
    expect(repairStreaming("See [the docs](https://exa")).toBe("See the docs");
    expect(repairStreaming("See [the do")).not.toContain("](");
  });

  test("whole text is left as it is", () => {
    const whole = "A **b** `c` [d](https://e.test)\n\n```\nf\n```";
    expect(repairStreaming(whole)).toBe(whole);
  });
});

describe("a change to a draft open in an editor (#266, #276)", () => {
  const BODY = { nodes: { approve: { type: "approval", title: "Old" } }, edges: [] };
  const AFTER = { nodes: { approve: { type: "approval", title: "New" } }, edges: [] };
  const proposal = {
    kind: "flow",
    path: "inventory/reorder",
    file: "inventory/reorder.flow.yaml",
    before: "",
    after: "",
    beforeLabel: "Draft",
    afterLabel: "The assistant's draft",
    base: { revision: 1, create: false },
    parts: ["nodes/approve"],
    body: { before: BODY, after: AFTER },
    link: "/t/t1/workspaces/w1/flows/edit/inventory/reorder",
  };
  const waiting = () => {
    kept = { id: "c1", title: "Reorder", workspace: null, messages: [], actions: [] };
    keep("user", "Rename the approval", null);
    keep("assistant", "", "waiting", "The assistant proposed a change.");
    kept.actions.push({
      id: "a1",
      messageId: `m${seq}`,
      tool: "draft_flow",
      summary: "Save a draft of `inventory/reorder`: 2 lines changed.",
      status: "pending",
      diff: proposal,
    });
  };
  let decided: Record<string, unknown>[];
  let refuse: { status: number; code: string; detail: string } | undefined;
  beforeEach(() => {
    decided = [];
    refuse = undefined;
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input) === `${BASE}/conversations/c1/actions/a1`) {
        decided.push(JSON.parse(String(init.body)));
        if (refuse) return json(refuse, refuse.status);
        return new Response('event: stop\ndata: {"reason":"end","message":""}\n\n', {
          status: 200,
        });
      }
      return inner(input, init);
    });
  });

  let written: Record<string, unknown> | undefined;
  function Editor() {
    useProposalApplier({
      kind: "flow",
      path: "inventory/reorder",
      read: () => structuredClone(BODY),
      write: (body) => {
        written = body;
      },
    });
    return null;
  }

  test("with the flow open in this tab, the card offers Apply, which lays it on the editor and says so", async () => {
    waiting();
    written = undefined;
    show(
      <>
        <Screen />
        <Editor />
      </>,
    );
    act(() => openAssistant("c1"));
    const apply = await within(panel()).findByRole("button", { name: "Apply" });
    expect(within(panel()).queryByRole("button", { name: "Do it" })).toBeNull();
    fireEvent.click(apply);
    await waitFor(() => expect(decided).toEqual([{ decision: "applied" }]));
    expect(written).toEqual(AFTER);
  });

  test("open nowhere here, Do it is pressed; open elsewhere, it is refused in words and still waits", async () => {
    waiting();
    refuse = {
      status: 409,
      code: "draft_open",
      detail:
        "Maya Brooks has this flow open, so the change is not saved behind them. Open the flow here and press Apply: it lands in your editor as one step to undo, and they see it when they next save.",
    };
    show(<Screen />);
    act(() => openAssistant("c1"));
    fireEvent.click(await within(panel()).findByRole("button", { name: "Do it" }));
    await waitFor(() => expect(decided).toEqual([{ decision: "do" }]));
    expect(
      await within(panel()).findByText(
        /^Maya Brooks has this flow open, so the change is not saved/,
      ),
    ).toBeTruthy();
    expect(within(panel()).getByRole("button", { name: "Do it" })).toBeTruthy();
  });
});

describe("a secret in the message (#379)", () => {
  const secretText = "connect it with password=hunter2-very-long";
  const warning = /This looks like a password or key/;

  test("it is held back with a warning, and Enter again does not send it", async () => {
    const box = await opened();
    fireEvent.change(box, { target: { value: secretText } });
    fireEvent.keyDown(box, { key: "Enter" });
    const alert = await within(panel()).findByText(warning);
    expect(alert.closest('[role="alert"]')).toBeTruthy();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(within(panel()).getByText(warning)).toBeTruthy();
    expect(posts).toEqual([]);
    // Editing the words clears it.
    fireEvent.change(box, { target: { value: `${secretText}x` } });
    expect(within(panel()).queryByText(warning)).toBeNull();
  });

  test("Remove it strips the secret and the rest can be sent", async () => {
    const box = await opened();
    fireEvent.change(box, { target: { value: secretText } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(await within(panel()).findByRole("button", { name: "Remove it" }));
    expect(composer().value).toBe("connect it with password=[removed]");
    expect(within(panel()).queryByText(warning)).toBeNull();
    expect(document.activeElement).toBe(composer());
    fireEvent.keyDown(composer(), { key: "Enter" });
    await waitFor(() => expect(stream).toBeTruthy());
    expect((posts[1]?.body as { text: string } | undefined)?.text).toBe(
      "connect it with password=[removed]",
    );
  });

  test("Send anyway sends the words as typed", async () => {
    const box = await opened();
    fireEvent.change(box, { target: { value: secretText } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(await within(panel()).findByRole("button", { name: "Send anyway" }));
    await waitFor(() => expect(stream).toBeTruthy());
    expect((posts[1]?.body as { text: string } | undefined)?.text).toBe(secretText);
  });
});
