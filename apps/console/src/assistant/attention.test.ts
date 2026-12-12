// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAssistant, openHelp, resetHelp, setSlotMode } from "../help/store.ts";
import {
  assistantShowing,
  getReplies,
  knowReplies,
  markSeen,
  noteEnded,
  noteWriting,
  pendingReplies,
  replyWords,
  resetReplies,
} from "./attention.ts";

afterEach(() => {
  resetReplies();
  resetHelp();
  vi.unstubAllGlobals();
});

describe("the replies that want the person's eye (#725)", () => {
  test("a reply that ends unseen waits with a dot, and is announced once", () => {
    knowReplies("t1", []);
    openHelp();
    noteWriting("t1", "c1", "Stock");
    expect(pendingReplies(getReplies())).toEqual([]);
    noteEnded("t1", "c1", "end");
    expect(pendingReplies(getReplies())).toEqual([{ id: "c1", title: "Stock", state: "ready" }]);
    expect(getReplies().ended).toEqual({ count: 1, state: "ready" });
  });

  test("one that waits on the person comes first, and says so", () => {
    knowReplies("t1", [{ id: "c1", title: null, state: "ready" }]);
    noteEnded("t1", "c2", "waiting");
    expect(pendingReplies(getReplies()).map((one) => one.id)).toEqual(["c2", "c1"]);
    expect(replyWords("waiting")).toBe("waiting for you");
    expect(replyWords("ready")).toBe("a reply is ready");
  });

  test("one that ends while its chat shows is not announced; Stop leaves nothing to see", () => {
    knowReplies("t1", []);
    openAssistant("c1");
    expect(assistantShowing("c1")).toBe(true);
    noteEnded("t1", "c1", "end");
    expect(getReplies().ended.count).toBe(0);
    // The chat that shows is not pointed to.
    expect(pendingReplies(getReplies(), "c1")).toEqual([]);
    noteEnded("t1", "c1", "stopped");
    expect(getReplies().items).toEqual([]);
  });

  test("a chat in the minimized window is not seen", () => {
    openAssistant("c1");
    setSlotMode("floating");
    setSlotMode("minimized");
    expect(assistantShowing("c1")).toBe(false);
  });

  test("seen takes the dot off here and on the instance; a reply being written keeps its mark", async () => {
    const posted: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      posted.push(String(input));
      return new Response(null, { status: 204 });
    });
    knowReplies("t1", [
      { id: "c1", title: null, state: "ready" },
      { id: "c2", title: null, state: "writing" },
    ]);
    markSeen("t1", "c1");
    markSeen("t1", "c2");
    expect(getReplies().items.map((one) => one.id)).toEqual(["c2"]);
    await vi.waitFor(() =>
      expect(posted).toEqual(["/api/v1/tenants/t1/assistant/conversations/c1/seen"]),
    );
  });
});
