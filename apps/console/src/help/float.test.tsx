// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { assistantShowing } from "../assistant/attention.ts";
import { PageHeader } from "../kit/PageHeader.tsx";
import { show } from "../testing.tsx";
import { forgetHelp } from "./content.ts";
import { SideDock } from "./SideDock.tsx";
import {
  closeHelp,
  enterSlotSession,
  FLOAT,
  firstFloatRect,
  fitFloat,
  floatCorner,
  getSlot,
  getSlotLayout,
  type KeptSlot,
  keptSlotKey,
  openAssistant,
  openHelp,
  resetHelp,
  resizeFloat,
  setFloatRect,
  setSlotMode,
  snapFloat,
  toggleAssistant,
  toggleHelp,
} from "./store.ts";

function windowOf(width: number, height = 900) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  windowOf(1440);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion")
      ? true
      : window.innerWidth >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async () => ({
    ok: false,
    status: 404,
    json: async () => ({}),
    text: async () => "",
  }));
});
afterEach(() => {
  cleanup();
  resetHelp();
  forgetHelp();
  vi.unstubAllGlobals();
});

const kept = (tenantId?: string): KeptSlot =>
  JSON.parse(sessionStorage.getItem(keptSlotKey(tenantId)) ?? "null");

describe("the floating window's geometry (#387)", () => {
  test("it first opens in the bottom-right corner, 16 px in and under the top bar", () => {
    expect(firstFloatRect(1440, 900)).toEqual({ x: 1004, y: 244, width: 420, height: 640 });
    // A window with less room gives it less.
    expect(firstFloatRect(400, 500)).toEqual({ x: 16, y: 64, width: 368, height: 420 });
  });

  test("fitting keeps it on screen and no smaller than 320 x 360", () => {
    expect(fitFloat({ x: -50, y: 0, width: 100, height: 100 }, 1440, 900)).toEqual({
      x: 16,
      y: 64,
      width: 320,
      height: 360,
    });
    expect(fitFloat({ x: 5000, y: 5000, width: 420, height: 640 }, 1440, 900)).toEqual({
      x: 1004,
      y: 244,
      width: 420,
      height: 640,
    });
    // As the person left it, when it is already on screen.
    const fine = { x: 100, y: 100, width: 500, height: 500 };
    expect(fitFloat(fine, 1440, 900)).toEqual(fine);
  });

  test("a small window shrinks it to the room there is, and a tiny one to less than its least", () => {
    expect(fitFloat({ x: 0, y: 0, width: 420, height: 640 }, 400, 500)).toEqual({
      x: 16,
      y: 64,
      width: 368,
      height: 420,
    });
    const tiny = fitFloat({ x: 0, y: 0, width: 420, height: 640 }, 300, 400);
    expect(tiny.width).toBe(268);
    expect(tiny.height).toBe(320);
    expect(tiny.x).toBe(16);
  });

  test("snapping: within 16 px of an edge it goes to the margin, of two it is in a corner", () => {
    const size = { width: 400, height: 400 };
    expect(snapFloat({ x: 20, y: 70, ...size }, 1440, 900)).toEqual({
      rect: { x: 16, y: 64, ...size },
      where: "the top-left corner",
    });
    // Exactly 16 px away still snaps.
    expect(snapFloat({ x: 32, y: 300, ...size }, 1440, 900)).toEqual({
      rect: { x: 16, y: 300, ...size },
      where: "the left edge",
    });
    expect(snapFloat({ x: 1008, y: 300, ...size }, 1440, 900).where).toBe("the right edge");
    expect(snapFloat({ x: 1010, y: 300, ...size }, 1440, 900).rect.x).toBe(1024);
    expect(snapFloat({ x: 400, y: 80, ...size }, 1440, 900)).toMatchObject({
      where: "the top edge",
      rect: { y: 64 },
    });
    expect(snapFloat({ x: 400, y: 490, ...size }, 1440, 900)).toMatchObject({
      where: "the bottom edge",
      rect: { y: 484 },
    });
    expect(snapFloat({ x: 1030, y: 490, ...size }, 1440, 900)).toMatchObject({
      where: "the bottom-right corner",
      rect: { x: 1024, y: 484 },
    });
    expect(snapFloat({ x: 20, y: 490, ...size }, 1440, 900).where).toBe("the bottom-left corner");
    expect(snapFloat({ x: 1030, y: 70, ...size }, 1440, 900).where).toBe("the top-right corner");
  });

  test("farther than 16 px from every edge it does not snap, and stays where it was let go", () => {
    const rect = { x: 100, y: 300, width: 400, height: 400 };
    expect(snapFloat(rect, 1440, 900)).toEqual({ rect, where: undefined });
    // 17 px from the left margin.
    expect(snapFloat({ ...rect, x: 33 }, 1440, 900).where).toBeUndefined();
  });

  test("resizing from an edge moves that edge and keeps the opposite one", () => {
    const from = { x: 200, y: 200, width: 400, height: 400 };
    expect(resizeFloat(from, "e", 50, 99, 1440, 900)).toEqual({ ...from, width: 450 });
    expect(resizeFloat(from, "s", 99, 50, 1440, 900)).toEqual({ ...from, height: 450 });
    expect(resizeFloat(from, "w", 50, 0, 1440, 900)).toEqual({ ...from, x: 250, width: 350 });
    expect(resizeFloat(from, "n", 0, -100, 1440, 900)).toEqual({ ...from, y: 100, height: 500 });
  });

  test("resizing from a corner moves both of its edges", () => {
    const from = { x: 200, y: 200, width: 400, height: 400 };
    expect(resizeFloat(from, "se", 20, 30, 1440, 900)).toEqual({
      ...from,
      width: 420,
      height: 430,
    });
    expect(resizeFloat(from, "nw", -20, -30, 1440, 900)).toEqual({
      x: 180,
      y: 170,
      width: 420,
      height: 430,
    });
    expect(resizeFloat(from, "ne", 20, -30, 1440, 900)).toEqual({
      x: 200,
      y: 170,
      width: 420,
      height: 430,
    });
    expect(resizeFloat(from, "sw", -20, 30, 1440, 900)).toEqual({
      x: 180,
      y: 200,
      width: 420,
      height: 430,
    });
  });

  test("resizing never goes under 320 x 360, and never past the room; the far edge stays put", () => {
    const from = { x: 200, y: 200, width: 400, height: 400 };
    expect(resizeFloat(from, "e", -500, 0, 1440, 900)).toEqual({ ...from, width: 320 });
    expect(resizeFloat(from, "w", 500, 0, 1440, 900)).toEqual({ ...from, x: 280, width: 320 });
    expect(resizeFloat(from, "s", 0, -500, 1440, 900)).toEqual({ ...from, height: 360 });
    expect(resizeFloat(from, "n", 0, 500, 1440, 900)).toEqual({ ...from, y: 240, height: 360 });
    expect(resizeFloat(from, "e", 5000, 0, 1440, 900)).toMatchObject({ x: 200, width: 1224 });
    expect(resizeFloat(from, "w", -5000, 0, 1440, 900)).toMatchObject({ x: 16, width: 584 });
    expect(resizeFloat(from, "n", 0, -5000, 1440, 900)).toMatchObject({ y: 64, height: 536 });
    expect(resizeFloat(from, "s", 0, 5000, 1440, 900)).toMatchObject({ y: 200, height: 684 });
  });

  test("the pill sits in the corner nearest the window", () => {
    expect(floatCorner({ x: 1004, y: 244, width: 420, height: 640 }, 1440, 900)).toEqual({
      across: "right",
      down: "bottom",
    });
    expect(floatCorner({ x: 16, y: 64, width: 400, height: 300 }, 1440, 900)).toEqual({
      across: "left",
      down: "top",
    });
    expect(floatCorner({ x: 16, y: 500, width: 400, height: 300 }, 1440, 900)).toEqual({
      across: "left",
      down: "bottom",
    });
    expect(floatCorner({ x: 1000, y: 64, width: 400, height: 300 }, 1440, 900)).toEqual({
      across: "right",
      down: "top",
    });
  });

  test("the numbers are the issue's", () => {
    expect(FLOAT).toMatchObject({ minWidth: 320, minHeight: 360, margin: 16, snap: 16, step: 16 });
  });
});

describe("the floating window is kept in the session (#387)", () => {
  const rect = { x: 120, y: 130, width: 500, height: 450 };

  test("the mode and the window's place and size are kept under the tenant", () => {
    act(() => enterSlotSession("t1"));
    act(() => openHelp());
    act(() => setSlotMode("floating"));
    act(() => setFloatRect(rect));
    expect(kept("t1")).toMatchObject({ mode: "floating", opens: "floating", floatRect: rect });
    act(() => setSlotMode("minimized"));
    expect(kept("t1")).toMatchObject({ mode: "minimized", floatRect: rect });
  });

  test("after a reload they are put back", () => {
    sessionStorage.setItem(
      keptSlotKey("t1"),
      JSON.stringify({
        mode: "floating",
        opens: "floating",
        dockWidth: 420,
        floatRect: rect,
        tab: "help",
      }),
    );
    act(() => enterSlotSession("t1"));
    expect(getSlot()).toMatchObject({ open: true, mode: "floating" });
    expect(getSlotLayout().floatRect).toEqual(rect);
  });

  test("a kept window with a place that is not numbers is read as having none", () => {
    sessionStorage.setItem(
      keptSlotKey("t1"),
      JSON.stringify({ mode: "floating", opens: "floating", floatRect: { x: "a" }, tab: "help" }),
    );
    act(() => enterSlotSession("t1"));
    expect(getSlot().mode).toBe("floating");
    expect(getSlotLayout().floatRect).toBeUndefined();
  });

  test("leaving a tenant while floating closes it, docks it, and forgets its place in the one left", () => {
    act(() => enterSlotSession("t1"));
    act(() => openHelp());
    act(() => setSlotMode("floating"));
    act(() => setFloatRect(rect));
    act(() => enterSlotSession("t2"));
    expect(getSlot()).toMatchObject({ open: false, mode: "docked" });
    expect(getSlotLayout().floatRect).toBeUndefined();
    expect(kept("t1")).toMatchObject({ mode: "closed", opens: "docked" });
    expect(kept("t1").floatRect).toBeUndefined();
    expect(kept("t2")).toMatchObject({ mode: "closed", opens: "docked" });
    expect(kept("t2").floatRect).toBeUndefined();
  });

  test("a minimized window is closed on leaving a tenant as well, and so is one leaving for the instance's screens", () => {
    act(() => enterSlotSession("t1"));
    act(() => openAssistant());
    act(() => setSlotMode("minimized"));
    act(() => enterSlotSession(undefined));
    expect(getSlot()).toMatchObject({ open: false, mode: "docked" });
    act(() => enterSlotSession("t3"));
    act(() => openHelp());
    act(() => setSlotMode("floating"));
    act(() => enterSlotSession(undefined));
    expect(getSlot()).toMatchObject({ open: false, mode: "docked" });
  });

  test("a page loaded in another tenant, or the instance's screens, closes the last one's window as well", () => {
    act(() => enterSlotSession("t1"));
    act(() => openHelp());
    act(() => setSlotMode("floating"));
    act(() => setFloatRect(rect));
    // A page load: the store starts again, and the tab's session is as it was.
    const session = { ...sessionStorage };
    act(() => resetHelp());
    for (const [name, value] of Object.entries(session)) sessionStorage.setItem(name, value);
    act(() => enterSlotSession(undefined));
    expect(getSlot().open).toBe(false);
    expect(kept("t1")).toMatchObject({ mode: "closed", opens: "docked" });
    expect(kept("t1").floatRect).toBeUndefined();
    // Back in the tenant, by another load, it is closed and opens docked.
    const after = { ...sessionStorage };
    act(() => resetHelp());
    for (const [name, value] of Object.entries(after)) sessionStorage.setItem(name, value);
    act(() => enterSlotSession("t1"));
    expect(getSlot()).toMatchObject({ open: false, mode: "docked" });
  });

  test("a page loaded again in the same tenant keeps its window", () => {
    act(() => enterSlotSession("t1"));
    act(() => openHelp());
    act(() => setSlotMode("floating"));
    act(() => setFloatRect(rect));
    const session = { ...sessionStorage };
    act(() => resetHelp());
    for (const [name, value] of Object.entries(session)) sessionStorage.setItem(name, value);
    act(() => enterSlotSession("t1"));
    expect(getSlot()).toMatchObject({ open: true, mode: "floating" });
    expect(getSlotLayout().floatRect).toEqual(rect);
  });

  test("leaving a tenant while docked is as it was in #386: it stays open", () => {
    act(() => enterSlotSession("t1"));
    act(() => openAssistant("c1"));
    act(() => setFloatRect(rect));
    act(() => enterSlotSession("t2"));
    expect(getSlot()).toMatchObject({ open: true, mode: "docked", tab: "assistant" });
    expect(getSlot().conversation).toBeUndefined();
    expect(getSlotLayout().floatRect).toEqual(rect);
  });

  test("opening while minimized brings the window back to floating, and keeps it open", () => {
    act(() => openHelp());
    act(() => setSlotMode("minimized"));
    act(() => openHelp());
    expect(getSlot()).toMatchObject({ open: true, mode: "floating" });

    act(() => setSlotMode("minimized"));
    act(() => openAssistant());
    expect(getSlot()).toMatchObject({ open: true, mode: "floating", tab: "assistant" });

    act(() => setSlotMode("minimized"));
    act(() => toggleAssistant());
    expect(getSlot()).toMatchObject({ open: true, mode: "floating", tab: "assistant" });
    // Shown, the key closes it as it always has.
    act(() => toggleAssistant());
    expect(getSlot().open).toBe(false);

    act(() => openHelp());
    act(() => setSlotMode("minimized"));
    act(() => toggleHelp());
    expect(getSlot()).toMatchObject({ open: true, mode: "floating", tab: "help" });
    act(() => toggleHelp());
    expect(getSlot().open).toBe(false);
  });

  test("a chat in the minimized window is not what the person sees, until it is brought back (#725)", () => {
    act(() => openAssistant("c1"));
    act(() => setSlotMode("floating"));
    expect(assistantShowing("c1")).toBe(true);
    act(() => setSlotMode("minimized"));
    expect(assistantShowing("c1")).toBe(false);
    act(() => setSlotMode("floating"));
    expect(assistantShowing("c1")).toBe(true);
  });
});

function Screen({ tenantId }: { tenantId?: string }) {
  return (
    <>
      <PageHeader title="Tables" description="Rows the workspace owns." />
      <SideDock tenantId={tenantId} />
    </>
  );
}

const popOut = () => document.querySelector<HTMLElement>("[data-slot-popout]");
const floating = () => document.querySelector<HTMLElement>('[data-slot-shell="floating"]');
const grip = () => screen.getByRole("button", { name: "Move or resize the panel" });

describe("the floating window (#387)", () => {
  test("Pop out is in the panel at 1440 and at 768 px, and not at 390 px", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    expect(popOut()).not.toBeNull();
    cleanup();
    resetHelp();
    act(() => windowOf(768));
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    expect(popOut()).not.toBeNull();
    cleanup();
    resetHelp();
    act(() => windowOf(390, 844));
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    expect(popOut()).toBeNull();
  });

  test("Pop out shows a window that is a dialog that is not modal; Dock returns it", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    expect(floating()).toBeNull();
    fireEvent.click(popOut() as HTMLElement);
    expect(getSlot()).toMatchObject({ open: true, mode: "floating" });
    const dialog = screen.getByRole("dialog", { name: "Help" });
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expect(dialog).toBe(floating());
    // Its first place is the bottom-right corner, in its own size.
    expect(dialog.style.left).toBe("1004px");
    expect(dialog.style.top).toBe("244px");
    expect(dialog.style.width).toBe("420px");
    expect(dialog.style.height).toBe("640px");
    expect(dialog.querySelectorAll("[data-slot-resize]")).toHaveLength(8);
    for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
      expect(dialog.querySelector(`[data-slot-resize="${edge}"]`)).not.toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: "Dock the panel" }));
    expect(getSlot()).toMatchObject({ open: true, mode: "docked" });
    expect(kept("t1")).toMatchObject({ mode: "docked", opens: "docked" });
  });

  test("Minimize shows the pill and hides the window; the pill brings it back", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    expect(document.querySelector("[data-slot-pill]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Minimize the panel" }));
    expect(getSlot().mode).toBe("minimized");
    const pill = document.querySelector<HTMLElement>("[data-slot-pill]");
    expect(pill).not.toBeNull();
    expect(floating()?.hasAttribute("hidden") ?? true).toBe(true);
    expect(screen.queryByRole("dialog", { name: "Help" })).toBeNull();

    fireEvent.click(pill as HTMLElement);
    expect(getSlot()).toMatchObject({ open: true, mode: "floating" });
    expect(document.querySelector("[data-slot-pill]")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Help" })).toBeTruthy();
  });

  test("the grip's arrow keys move the window by 16 px, and with Shift resize it from its bottom-right", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    expect(getSlotLayout().floatRect).toBeUndefined();

    fireEvent.keyDown(grip(), { key: "ArrowLeft" });
    expect(getSlotLayout().floatRect).toEqual({ x: 988, y: 244, width: 420, height: 640 });
    fireEvent.keyDown(grip(), { key: "ArrowUp" });
    expect(getSlotLayout().floatRect).toMatchObject({ x: 988, y: 228 });
    fireEvent.keyDown(grip(), { key: "ArrowRight" });
    fireEvent.keyDown(grip(), { key: "ArrowDown" });
    expect(getSlotLayout().floatRect).toMatchObject({ x: 1004, y: 244 });
    expect(floating()?.style.left).toBe("1004px");

    // Smaller: the bottom-right edge moves left, the top-left stays.
    fireEvent.keyDown(grip(), { key: "ArrowLeft", shiftKey: true });
    expect(getSlotLayout().floatRect).toEqual({ x: 1004, y: 244, width: 404, height: 640 });
    fireEvent.keyDown(grip(), { key: "ArrowUp", shiftKey: true });
    expect(getSlotLayout().floatRect).toMatchObject({ width: 404, height: 624 });
    // Moved first, then it has room to grow to the right.
    fireEvent.keyDown(grip(), { key: "ArrowLeft" });
    fireEvent.keyDown(grip(), { key: "ArrowRight", shiftKey: true });
    expect(getSlotLayout().floatRect).toEqual({ x: 988, y: 244, width: 420, height: 624 });
    expect(kept("t1")).toMatchObject({ floatRect: { x: 988, y: 244, width: 420, height: 624 } });
  });

  test("the window cannot be moved off the screen by the keys", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    fireEvent.keyDown(grip(), { key: "ArrowRight" });
    expect(getSlotLayout().floatRect).toMatchObject({ x: 1004 });
    fireEvent.keyDown(grip(), { key: "ArrowDown" });
    expect(getSlotLayout().floatRect).toMatchObject({ y: 244 });
  });

  test("Escape inside the window closes the slot", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    fireEvent.keyDown(grip(), { key: "Escape" });
    expect(getSlot().open).toBe(false);
  });

  test("the close button closes it, and it opens again floating, as last used", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    fireEvent.click(within(floating() as HTMLElement).getByRole("button", { name: "Close help" }));
    expect(getSlot()).toMatchObject({ open: false, mode: "floating" });
    act(() => toggleHelp());
    expect(getSlot()).toMatchObject({ open: true, mode: "floating" });
  });

  test("a smaller browser window keeps it within the screen, and a larger one gives its size back", () => {
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    act(() => setFloatRect({ x: 900, y: 200, width: 500, height: 640 }));
    expect(screen.getByRole("dialog", { name: "Help" }).style.left).toBe("900px");

    const inside = (width: number, height: number) => {
      const el = screen.getByRole("dialog", { name: "Help" });
      const left = Number.parseFloat(el.style.left);
      const top = Number.parseFloat(el.style.top);
      const w = Number.parseFloat(el.style.width);
      const h = Number.parseFloat(el.style.height);
      expect(left).toBeGreaterThanOrEqual(16);
      expect(top).toBeGreaterThanOrEqual(64);
      expect(left + w).toBeLessThanOrEqual(width - 16);
      expect(top + h).toBeLessThanOrEqual(height - 16);
      expect(w).toBeGreaterThanOrEqual(320);
      expect(h).toBeGreaterThanOrEqual(360);
    };
    act(() => windowOf(800, 600));
    inside(800, 600);
    expect(screen.getByRole("dialog", { name: "Help" }).style.width).toBe("500px");
    // What was kept is as the person left it.
    expect(getSlotLayout().floatRect).toEqual({ x: 900, y: 200, width: 500, height: 640 });

    act(() => windowOf(780, 500));
    inside(780, 500);
    act(() => windowOf(1440, 900));
    expect(screen.getByRole("dialog", { name: "Help" }).style.left).toBe("900px");
  });

  test("a browser window made narrower than 1280 px, and wider again, keeps the same window and the focus in it (#958)", () => {
    // The browser tells each width's listeners by itself: the first is heard, and drawn, before the next.
    const lists = new Map<string, Set<() => void>>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion")
        ? true
        : window.innerWidth >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
      addEventListener: (_: string, listener: () => void) => {
        lists.set(query, (lists.get(query) ?? new Set()).add(listener));
      },
      removeEventListener: (_: string, listener: () => void) => lists.get(query)?.delete(listener),
    }));
    const resizeTo = (width: number) => {
      act(() => windowOf(width));
      for (const listeners of lists.values())
        act(() => {
          for (const listener of [...listeners]) listener();
        });
    };
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    const first = floating();
    grip().focus();
    for (const width of [1200, 1440]) {
      resizeTo(width);
      expect(floating(), `at ${width} px`).toBe(first);
      expect(document.activeElement, `at ${width} px`).toBe(grip());
    }
  });

  test("the window is not drawn on a phone, where the slot takes the screen whatever its mode", () => {
    act(() => windowOf(390, 844));
    show(<Screen tenantId="t1" />);
    act(() => openHelp("data-tables"));
    act(() => setSlotMode("floating"));
    expect(floating()).toBeNull();
    expect(getSlot().open).toBe(true);
    act(() => closeHelp());
  });
});
