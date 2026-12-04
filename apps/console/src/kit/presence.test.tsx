// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useTenantStream } from "../stream.ts";
import { DraftPresence, type Present, presenceWords } from "./presence.tsx";
import { useEditorOpenFor, useProposalApplier } from "./proposals.tsx";

/**
 * Who else is in a draft (#276): one quiet line in every editor's header, live from the stream,
 * with the assistant in it, and nothing when the person is alone.
 */

const person = (name: string, state: Present["state"], more: Partial<Present> = {}): Present => ({
  key: `k-${name}-${state}`,
  name,
  state,
  assistant: false,
  you: false,
  ...more,
});

describe("the words", () => {
  test("alone, nothing is said", () => {
    expect(presenceWords([], "flow")).toBe("");
  });

  test("people, by what they do", () => {
    expect(presenceWords([person("Maya Brooks", "editing")], "flow")).toBe(
      "Maya Brooks is editing.",
    );
    expect(
      presenceWords([person("Devi Shah", "editing"), person("Maya Brooks", "editing")], "flow"),
    ).toBe("Devi Shah and Maya Brooks are editing.");
    expect(
      presenceWords(
        [person("A", "editing"), person("B", "editing"), person("C", "editing")],
        "flow",
      ),
    ).toBe("A and 2 others are editing.");
    expect(
      presenceWords([person("Maya Brooks", "editing"), person("Vic", "viewing")], "flow"),
    ).toBe("Maya Brooks is editing. Vic is viewing.");
  });

  test("the same person in two tabs is said once; the person's own other tab is said as theirs", () => {
    expect(
      presenceWords(
        [
          person("Maya Brooks", "editing"),
          { ...person("Maya Brooks", "editing"), key: "k2" },
          person("Me", "editing", { you: true }),
        ],
        "script",
      ),
    ).toBe("Maya Brooks is editing. You have this script open in another tab.");
  });

  test("the assistant: the person's own, and someone else's", () => {
    expect(
      presenceWords([person("Devi Shah", "reading", { assistant: true, you: true })], "flow"),
    ).toBe("The assistant is reading this flow.");
    expect(
      presenceWords([person("Devi Shah", "preparing", { assistant: true, you: true })], "flow"),
    ).toBe("The assistant is preparing a change to this flow.");
    expect(
      presenceWords(
        [person("Maya Brooks", "editing"), person("Devi Shah", "reading", { assistant: true })],
        "table",
      ),
    ).toBe("Maya Brooks is editing. Devi Shah's assistant is reading this table.");
  });

  test("the person's assistant in two chats is said once (#409)", () => {
    const twice = [
      person("Devi Shah", "preparing", { assistant: true, you: true }),
      person("Devi Shah", "preparing", { assistant: true, you: true }),
    ];
    expect(presenceWords(twice, "model")).toBe(
      "The assistant is preparing a change to this model.",
    );
  });
});

/** A stand-in for the browser's EventSource that the test drives. */
class FakeSource {
  static last: FakeSource | undefined;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly #listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor() {
    FakeSource.last = this;
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), listener]);
  }
  close() {}
  emit(name: string, data: unknown) {
    this.readyState = 1;
    for (const listener of this.#listeners.get(name) ?? []) {
      listener(new MessageEvent(name, { data: JSON.stringify(data) }));
    }
  }
}

const root = "/tenants/t1/workspaces/w1";
const at = `/api/v1${root}/presence/inventory/reorder`;
let people: Present[];
let calls: { method: string; address: string; body?: unknown; keepalive?: boolean }[];

beforeEach(() => {
  people = [];
  calls = [];
  FakeSource.last = undefined;
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      address,
      ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
      ...(init.keepalive ? { keepalive: true } : {}),
    });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ people, heartbeatMs: 10_000, expiryMs: 30_000 });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Editor({ path = "inventory/reorder" }: { path?: string }) {
  useTenantStream("t1");
  return <DraftPresence root={root} path={path} editing noun="flow" />;
}

describe("the line in an editor's header", () => {
  test("says the tab is here, shows who else is, and follows the stream", async () => {
    people = [person("Maya Brooks", "editing")];
    const { container } = render(<Editor />);
    await screen.findByText("Maya Brooks is editing.");
    const put = calls.find((one) => one.method === "PUT");
    expect(put?.address).toBe(at);
    expect(put?.body).toEqual({
      session: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
      editing: true,
    });
    // The faces are the words' picture; the words are what is said.
    expect(container.querySelector("[data-draft-presence] [aria-hidden='true']")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Maya Brooks is editing.");

    // The assistant starts reading: the stream says the draft changed, and the line asks again.
    people = [
      person("Maya Brooks", "editing"),
      person("Devi Shah", "reading", { assistant: true, you: true }),
    ];
    act(() =>
      FakeSource.last?.emit("presence", { k: "presence", w: "w1", p: "inventory/reorder" }),
    );
    await screen.findByText("Maya Brooks is editing. The assistant is reading this flow.");
    expect(
      calls.some((one) => one.method === "GET" && one.address.startsWith(`${at}?session=`)),
    ).toBe(true);

    // A signal for another draft, or another workspace, is not this line's.
    const asked = calls.length;
    act(() => FakeSource.last?.emit("presence", { k: "presence", w: "w1", p: "inventory/other" }));
    act(() =>
      FakeSource.last?.emit("presence", { k: "presence", w: "w2", p: "inventory/reorder" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.length).toBe(asked);

    // Everyone leaves: nothing is shown, and the polite region stays for the next arrival.
    people = [];
    act(() =>
      FakeSource.last?.emit("presence", { k: "presence", w: "w1", p: "inventory/reorder" }),
    );
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(""));
    expect(container.querySelector("[data-draft-presence]")?.className).toBe("sr-only");
  });

  test("says it is going when the editor closes, so others see it at once", async () => {
    const { unmount } = render(<Editor />);
    await waitFor(() => expect(calls.some((one) => one.method === "PUT")).toBe(true));
    unmount();
    const gone = calls.find((one) => one.method === "DELETE");
    expect(gone?.address).toMatch(new RegExp(`^${at}\\?session=`));
    expect(gone?.keepalive).toBe(true);
  });

  test("says it is still there on every heartbeat", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Editor />);
    await waitFor(() => expect(calls.filter((one) => one.method === "PUT")).toHaveLength(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await waitFor(() => expect(calls.filter((one) => one.method === "PUT")).toHaveLength(2));
  });

  test("a heartbeat that fails keeps what was read, and says once it may be out of date", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    people = [person("Maya Brooks", "editing")];
    render(<Editor />);
    await screen.findByText("Maya Brooks is editing.");
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    await screen.findByText(
      "Maya Brooks is editing. This may have changed: the connection is down.",
    );
  });

  test("a draft not saved yet says nothing and asks nothing", async () => {
    render(<DraftPresence root={root} path={undefined} editing noun="flow" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toEqual([]);
  });
});

describe("Apply follows the editors open in this tab", () => {
  function Card() {
    return <p>{useEditorOpenFor("flow", "inventory/reorder") ? "Apply" : "Do it"}</p>;
  }
  function Open() {
    useProposalApplier({
      kind: "flow",
      path: "inventory/reorder",
      read: () => ({}),
      write: () => {},
    });
    return null;
  }

  test("the card offers Apply while the flow's editor is open, and Do it once it closes", async () => {
    const { rerender } = render(<Card />);
    expect(screen.getByText("Do it")).toBeTruthy();
    rerender(
      <>
        <Card />
        <Open />
      </>,
    );
    await screen.findByText("Apply");
    rerender(<Card />);
    await screen.findByText("Do it");
  });
});
