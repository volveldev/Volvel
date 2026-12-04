// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getSlot, openAssistant, resetHelp } from "../help/store.ts";
import { answer, show } from "../testing.tsx";
import { AssistantChats } from "./AssistantChats.tsx";

const BASE = "/api/v1/tenants/t1/assistant/conversations";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const chat = (
  id: string,
  title: string | null,
  tokens: { input: number; output: number; cached: number | null } = {
    input: 10,
    output: 2,
    cached: null,
  },
) => ({
  id,
  title,
  workspace: null,
  createdAt: "2026-12-01T10:00:00Z",
  lastMessageAt: "2026-12-01T10:05:00Z",
  tokens,
});

let items: ReturnType<typeof chat>[];
let nextCursor: string | null;
let calls: { url: string; method: string; body?: unknown }[];
let listFails: boolean;
let patchRefusal: { status: number; detail: string } | undefined;

beforeEach(() => {
  items = [chat("c1", "Reorder A-102"), chat("c2", null)];
  nextCursor = null;
  calls = [];
  listFails = false;
  patchRefusal = undefined;
  resetHelp();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    calls.push({ url, method, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (url.startsWith(`${BASE}?`) && method === "GET") {
      if (listFails) return json({ detail: "The list is down." }, 500);
      if (url.includes("cursor=n1")) {
        return json({ items: [chat("c3", "Second page")], nextCursor: null, keptDays: 90 });
      }
      return json({ items, nextCursor, keptDays: 90 });
    }
    if (method === "PATCH") {
      if (patchRefusal) return json({ detail: patchRefusal.detail }, patchRefusal.status);
      return json({});
    }
    if (url === BASE && method === "DELETE") return json({ deleted: items.length });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return json({}, 404);
  });
});

afterEach(cleanup);

const draw = (readOnly = false, onBack = vi.fn()) => {
  show(<AssistantChats tenantId="t1" readOnly={readOnly} onBack={onBack} />);
  return onBack;
};

describe("AssistantChats", () => {
  test("loads, lists newest first as given, marks the open chat and says how long chats are kept", async () => {
    openAssistant("c1");
    draw();
    const list = await screen.findByRole("list", { name: "Your chats" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText("Reorder A-102")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("New chat")).toBeTruthy();
    expect(within(list).getAllByRole("button", { current: true })).toHaveLength(1);
    expect(screen.getByText("Chats are kept for 90 days after their last message.")).toBeTruthy();
  });

  test("each chat says what it used in the words of Usage this month: cached only when reported, nothing before a reply (#463)", async () => {
    items = [
      chat("c1", "Reorder A-102", { input: 12_400, output: 300, cached: 9_800 }),
      chat("c2", "No cache here", { input: 1_800, output: 40, cached: null }),
      chat("c3", "Not answered yet", { input: 0, output: 0, cached: null }),
    ];
    draw();
    const list = await screen.findByRole("list", { name: "Your chats" });
    const rows = within(list).getAllByRole("listitem");
    expect(
      within(rows[0] as HTMLElement).getByText("12,400 sent · 9,800 cached · 300 written"),
    ).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("1,800 sent · 40 written")).toBeTruthy();
    expect((rows[1] as HTMLElement).textContent).not.toContain("cached");
    expect((rows[2] as HTMLElement).textContent).not.toContain("sent");
  });

  test("shows a loading state first", () => {
    draw();
    expect(screen.getByLabelText("Loading your chats")).toBeTruthy();
  });

  test("says when there are none yet", async () => {
    items = [];
    draw();
    expect(await screen.findByText("Your chats will be listed here.")).toBeTruthy();
  });

  test("says when none match the search, and clears it", async () => {
    draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.change(screen.getByLabelText("Search your chats by title"), {
      target: { value: "zzz" },
    });
    expect(screen.getByText(/No chat's title has 'zzz'\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByRole("list", { name: "Your chats" })).toBeTruthy();
  });

  test("a failed load says so and Retry asks again", async () => {
    listFails = true;
    draw();
    expect(await screen.findByText(/Your chats could not be loaded/)).toBeTruthy();
    listFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("list", { name: "Your chats" })).toBeTruthy();
  });

  test("Load more asks for the next page by its cursor", async () => {
    nextCursor = "n1";
    draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Second page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  test("opening a chat opens it in the panel and goes back", async () => {
    const onBack = draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByText("Reorder A-102"));
    expect(getSlot().conversation).toBe("c1");
    expect(onBack).toHaveBeenCalled();
  });

  test("New chat opens a new chat; Escape goes back", async () => {
    const onBack = draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.keyDown(screen.getByRole("list", { name: "Your chats" }), { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
    openAssistant("c1");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(getSlot().conversation).toBeUndefined();
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  test("read-only: no New chat, and the reason is said; rename and delete stay", async () => {
    draw(true);
    await screen.findByRole("list", { name: "Your chats" });
    expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
    expect(screen.getByText(/You can read, rename and delete your chats/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename Reorder A-102" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete Reorder A-102" })).toBeTruthy();
  });

  test("rename: Enter saves with a PATCH, and the title changes", async () => {
    const onBack = draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByRole("button", { name: "Rename Reorder A-102" }));
    const field = screen.getByLabelText("Title of Reorder A-102");
    fireEvent.change(field, { target: { value: "Stock" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByText("Stock")).toBeTruthy();
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.url).toBe(`${BASE}/c1`);
    expect(patch?.body).toEqual({ title: "Stock" });
    expect(onBack).not.toHaveBeenCalled();
  });

  test("rename: Escape restores and does not leave the view", async () => {
    const onBack = draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByRole("button", { name: "Rename Reorder A-102" }));
    const field = screen.getByLabelText("Title of Reorder A-102");
    fireEvent.change(field, { target: { value: "Other" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(await screen.findByText("Reorder A-102")).toBeTruthy();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    expect(onBack).not.toHaveBeenCalled();
  });

  test("rename: a blank title is refused with words and the field stays", async () => {
    draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByRole("button", { name: "Rename Reorder A-102" }));
    const field = screen.getByLabelText("Title of Reorder A-102");
    fireEvent.change(field, { target: { value: "  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "A chat needs a title: type a word or press Escape to keep its name.",
    );
    expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
  });

  test("rename: the server's refusal is shown and the field stays", async () => {
    patchRefusal = { status: 400, detail: "That title is not allowed." };
    draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByRole("button", { name: "Rename Reorder A-102" }));
    const field = screen.getByLabelText("Title of Reorder A-102");
    fireEvent.change(field, { target: { value: "Bad" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect((await screen.findByRole("alert")).textContent).toContain("That title is not allowed.");
    expect(screen.getByLabelText("Title of Reorder A-102")).toBeTruthy();
  });

  test("delete one asks first, then removes it and announces it", async () => {
    draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByRole("button", { name: "Delete Reorder A-102" }));
    const said = await answer("Delete chat");
    expect(said).toContain("Delete this chat? It is removed for good.");
    await waitFor(() => expect(screen.queryByText("Reorder A-102")).toBeNull());
    expect(calls.some((call) => call.method === "DELETE" && call.url === `${BASE}/c1`)).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Deleted Reorder A-102.");
  });

  test("deleting the open chat leaves a new chat in the panel", async () => {
    openAssistant("c1");
    draw();
    await screen.findByRole("list", { name: "Your chats" });
    fireEvent.click(screen.getByRole("button", { name: "Delete Reorder A-102" }));
    await answer("Delete chat");
    await waitFor(() => expect(getSlot().conversation).toBeUndefined());
  });

  test("delete all gives the count, and empties the list", async () => {
    openAssistant("c2");
    draw();
    await screen.findByRole("list", { name: "Your chats" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete all my chats" }));
    });
    const said = await answer("Delete all 2");
    expect(said).toContain("Delete all 2 of your chats? They are removed for good.");
    expect(await screen.findByText("Your chats will be listed here.")).toBeTruthy();
    expect(getSlot().conversation).toBeUndefined();
  });
});
