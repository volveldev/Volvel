// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PageHeader } from "../kit/PageHeader.tsx";
import { show } from "../testing.tsx";
import { forgetHelp } from "./content.ts";
import { SideDock } from "./SideDock.tsx";
import {
  clampDock,
  closeHelp,
  enterSlotSession,
  getSlot,
  getSlotLayout,
  type KeptSlot,
  keptSlotKey,
  openAssistant,
  openedByRestore,
  openHelp,
  resetHelp,
  setConversation,
  setSectionTopic,
  setSlotMode,
  toggleHelp,
} from "./store.ts";

/** The documentation as it is built, read from the package the console ships. */
const DOCS = join(dirname(fileURLToPath(import.meta.url)), "../../../../packages/docs/dist");

let still = false;
function windowOf(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  still = false;
  windowOf(1440);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion")
      ? still
      : 1440 >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (url: string) => {
    const file = join(DOCS, String(url).replace(/^\/help\//, ""));
    try {
      const text = readFileSync(file, "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
    } catch {
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
  });
});
afterEach(() => {
  cleanup();
  resetHelp();
  forgetHelp();
  vi.unstubAllGlobals();
});

function Screen({ tenantId }: { tenantId?: string }) {
  return (
    <>
      <PageHeader title="Tables" description="Rows the workspace owns." />
      <SideDock tenantId={tenantId} />
    </>
  );
}

const shell = () => document.querySelector("[data-slot-shell]") as HTMLElement;
const edge = () => screen.getByRole("separator", { name: "Resize the panel" });
const kept = (tenantId?: string): KeptSlot =>
  JSON.parse(sessionStorage.getItem(keptSlotKey(tenantId)) ?? "null");

describe("the docked panel's width (#386)", () => {
  test("starts at 420 px, and stays between 340 px and half the window", () => {
    expect(clampDock(420, 1440)).toBe(420);
    expect(clampDock(100, 1440)).toBe(340);
    expect(clampDock(900, 1440)).toBe(720);
    // A window too narrow for half of it to be 340 px still gives the least.
    expect(clampDock(500, 600)).toBe(340);
  });

  test("its left edge is a separator with a value, which the arrow keys change by 16 px and Home resets", () => {
    show(<Screen />);
    act(() => openHelp("data-tables"));
    expect(shell().style.width).toBe("420px");
    expect(edge().getAttribute("aria-orientation")).toBe("vertical");
    expect(edge().getAttribute("aria-valuenow")).toBe("420");
    expect(edge().getAttribute("aria-valuemin")).toBe("340");
    expect(edge().getAttribute("aria-valuemax")).toBe("720");
    expect(edge().getAttribute("aria-valuetext")).toBe("420 pixels wide");
    expect(edge().tabIndex).toBe(0);

    // The edge is on the panel's left: left makes it wider.
    fireEvent.keyDown(edge(), { key: "ArrowLeft" });
    expect(getSlotLayout().dockWidth).toBe(436);
    expect(shell().style.width).toBe("436px");
    expect(edge().getAttribute("aria-valuenow")).toBe("436");
    fireEvent.keyDown(edge(), { key: "ArrowRight" });
    fireEvent.keyDown(edge(), { key: "ArrowRight" });
    expect(getSlotLayout().dockWidth).toBe(404);
    fireEvent.keyDown(edge(), { key: "Home" });
    expect(getSlotLayout().dockWidth).toBe(420);
    // Never past its limits.
    for (let step = 0; step < 30; step += 1) fireEvent.keyDown(edge(), { key: "ArrowLeft" });
    expect(getSlotLayout().dockWidth).toBe(720);
  });

  test("dragged, it follows the pointer with its width beside it, and is kept once let go", () => {
    show(<Screen />);
    act(() => openHelp("data-tables"));
    // happy-dom lays nothing out: the panel is as wide as it is told.
    Object.defineProperty(shell(), "offsetWidth", { value: 420, configurable: true });
    fireEvent.pointerDown(edge(), { button: 0, clientX: 1020, pointerId: 1 });
    expect(document.documentElement.hasAttribute("data-resizing-slot")).toBe(true);
    fireEvent.pointerMove(edge(), { clientX: 960, pointerId: 1 });
    expect(shell().style.width).toBe("480px");
    expect(document.querySelector("[data-slot-width]")?.textContent).toBe("480 px");
    // Nothing is kept, or drawn again elsewhere, until it is let go.
    expect(getSlotLayout().dockWidth).toBe(420);
    fireEvent.pointerMove(edge(), { clientX: 200, pointerId: 1 });
    expect(shell().style.width).toBe("720px");
    fireEvent.pointerUp(edge(), { clientX: 200, pointerId: 1 });
    expect(getSlotLayout().dockWidth).toBe(720);
    expect(document.querySelector("[data-slot-width]")).toBeNull();
    expect(document.documentElement.hasAttribute("data-resizing-slot")).toBe(false);

    fireEvent.doubleClick(edge());
    expect(getSlotLayout().dockWidth).toBe(420);
    expect(shell().style.width).toBe("420px");
  });

  test("a narrower window clamps it again, and a wider one gives back the width that was set", () => {
    show(<Screen />);
    act(() => openHelp("data-tables"));
    for (let step = 0; step < 30; step += 1) fireEvent.keyDown(edge(), { key: "ArrowLeft" });
    expect(shell().style.width).toBe("720px");
    act(() => windowOf(1300));
    expect(shell().style.width).toBe("650px");
    expect(edge().getAttribute("aria-valuemax")).toBe("650");
    act(() => windowOf(1440));
    expect(shell().style.width).toBe("720px");
  });
});

describe("the slot is kept in the tab's session, for each tenant (#386)", () => {
  test("the mode, the width, the tab, the help's page and the chat are kept under the tenant", () => {
    show(<Screen tenantId="t1" />);
    act(() => openAssistant("c1"));
    fireEvent.keyDown(edge(), { key: "ArrowLeft" });
    expect(kept("t1")).toMatchObject({
      mode: "docked",
      opens: "docked",
      dockWidth: 436,
      tab: "assistant",
      chat: "c1",
    });
    act(() => setSectionTopic("data-tables"));
    act(() => openHelp("build-flows"));
    expect(kept("t1")).toMatchObject({
      tab: "help",
      page: { target: "build-flows", topic: "data-tables", fromChat: false },
      chat: "c1",
    });
    act(() => closeHelp());
    expect(kept("t1")).toMatchObject({ mode: "closed", opens: "docked" });
  });

  test("after a reload it is put back as it was, without taking focus from the page", async () => {
    sessionStorage.setItem(
      keptSlotKey("t1"),
      JSON.stringify({ mode: "docked", opens: "docked", dockWidth: 500, tab: "help" }),
    );
    show(<Screen tenantId="t1" />);
    await waitFor(() => expect(getSlot().open).toBe(true));
    expect(openedByRestore()).toBe(true);
    expect(shell().style.width).toBe("500px");
    await waitFor(() => expect(shell().querySelector("h2")).toBeTruthy());
    expect(shell().contains(document.activeElement)).toBe(false);
    // Opened by the person, it takes focus again as it always has.
    act(() => closeHelp());
    act(() => openHelp());
    expect(openedByRestore()).toBe(false);
  });

  test("the help's page comes back once the screen says its topic again, and is left behind on another screen", () => {
    sessionStorage.setItem(
      keptSlotKey("t1"),
      JSON.stringify({
        mode: "docked",
        opens: "docked",
        dockWidth: 420,
        tab: "help",
        page: { target: "build-flows", topic: "data-tables", fromChat: true },
      }),
    );
    act(() => enterSlotSession("t1"));
    // On its way, the screen says its section's topic before its page's.
    act(() => setSectionTopic("workspace-overview"));
    expect(getSlot()).toMatchObject({ target: "build-flows", fromChat: true });
    act(() => setSectionTopic("data-tables"));
    expect(getSlot()).toMatchObject({ target: "build-flows", fromChat: true });
    // Settled: another screen now leaves the page behind, as it always has.
    act(() => setSectionTopic("build-flows"));
    expect(getSlot()).toMatchObject({ target: undefined, fromChat: false });
  });

  test("a screen that never says the kept topic again leaves the page behind", () => {
    vi.useFakeTimers();
    sessionStorage.setItem(
      keptSlotKey("t1"),
      JSON.stringify({
        mode: "closed",
        opens: "docked",
        dockWidth: 420,
        tab: "help",
        page: { target: "build-flows", topic: "data-tables", fromChat: false },
      }),
    );
    act(() => enterSlotSession("t1"));
    act(() => setSectionTopic("workspace-overview"));
    expect(getSlot().target).toBe("build-flows");
    act(() => vi.advanceTimersByTime(2500));
    expect(getSlot().target).toBeUndefined();
    vi.useRealTimers();
  });

  test("another tenant has its own; one with nothing kept keeps the panel as it is shown, not the chat", () => {
    act(() => enterSlotSession("t1"));
    act(() => openAssistant("c1"));
    act(() => setSlotMode("docked"));
    act(() => enterSlotSession("t2"));
    expect(getSlot()).toMatchObject({ open: true, tab: "assistant", conversation: undefined });
    act(() => setConversation("c2"));
    act(() => closeHelp());
    act(() => enterSlotSession("t1"));
    expect(getSlot()).toMatchObject({ open: true, tab: "assistant", conversation: "c1" });
    act(() => enterSlotSession("t2"));
    expect(getSlot()).toMatchObject({ open: false, conversation: "c2" });
  });

  test("the top bar's buttons and keys open it in the mode last used this session", () => {
    act(() => enterSlotSession("t1"));
    act(() => openHelp());
    act(() => setSlotMode("floating"));
    act(() => closeHelp());
    expect(kept("t1")).toMatchObject({ mode: "closed", opens: "floating" });
    act(() => toggleHelp());
    expect(getSlot()).toMatchObject({ open: true, mode: "floating", tab: "help" });
    expect(kept("t1")).toMatchObject({ mode: "floating" });
  });

  test("what the session holds is read with care: anything else is as if nothing was kept", () => {
    sessionStorage.setItem(keptSlotKey("t1"), "{not json");
    act(() => enterSlotSession("t1"));
    expect(getSlot().open).toBe(false);
    sessionStorage.setItem(
      keptSlotKey("t2"),
      JSON.stringify({ mode: "sideways", dockWidth: "wide", tab: 3, chat: 4 }),
    );
    act(() => enterSlotSession("t2"));
    expect(getSlot()).toMatchObject({ open: false, mode: "docked", tab: "help" });
    expect(getSlotLayout().dockWidth).toBe(420);
  });
});
