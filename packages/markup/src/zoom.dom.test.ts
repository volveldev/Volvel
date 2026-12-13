// @vitest-environment happy-dom
/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ENHANCE_SCRIPT } from "./enhance.js";
import { holdScroll } from "./hold.js";

/** The page's script, run on a page of the shape the renderer draws: a picture pressed opens it larger. */
const PAGE = `<div class="vd-doc">
<p><button type="button" class="vd-zoom" data-vd-zoom="" id="one"><img src="/a.png" alt="The deploy screen"></button></p>
<figure class="vd-screenshot"><button type="button" class="vd-zoom" data-vd-zoom="" id="pair"><img class="vd-shot-light" src="/l.png" alt="Pair" style="display:none"><img class="vd-shot-dark" src="/d.png" alt="" aria-hidden="true"></button></figure>
<a href="/x" id="after">after</a></div>`;

const run = (still = true) => {
  const media = (query: string) => ({
    matches: still && query.includes("reduced-motion"),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("matchMedia", media);
  window.matchMedia = media as never;
  new Function(ENHANCE_SCRIPT)();
};
// The script listens on the document, which outlives each test: its listeners are taken off after.
const added: [string, EventListenerOrEventListenerObject][] = [];
const modal = () => document.querySelector<HTMLDialogElement>("dialog.vd-lightbox");

beforeEach(() => {
  const original = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation(
    (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      added.push([type, listener]);
      original(type, listener, options);
    },
  );
  document.body.innerHTML = PAGE;
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
afterEach(() => {
  for (const [type, listener] of added.splice(0)) document.removeEventListener(type, listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the larger view of a picture", () => {
  test("opens on a press, shows the whole picture with its words as the caption, and is named", () => {
    run();
    const opener = document.getElementById("one") as HTMLElement;
    opener.focus();
    opener.click();
    const box = modal() as HTMLDialogElement;
    expect(box.open).toBe(true);
    expect(box.getAttribute("aria-label")).toBe("The deploy screen");
    expect(box.querySelector("img")?.getAttribute("src")).toBe("/a.png");
    expect(box.querySelector("figcaption")?.textContent).toBe("The deploy screen");
    expect(document.activeElement).toBe(box.querySelector(".vd-lightbox-close"));
  });

  test("closes with Escape, with the button and by a press outside, and gives focus back", () => {
    run();
    const opener = document.getElementById("one") as HTMLElement;
    for (const how of ["escape", "button", "outside"]) {
      opener.focus();
      opener.click();
      const box = modal() as HTMLDialogElement;
      expect(box.open).toBe(true);
      if (how === "escape") box.dispatchEvent(new Event("cancel", { cancelable: true }));
      if (how === "button") (box.querySelector(".vd-lightbox-close") as HTMLElement).click();
      if (how === "outside") box.click();
      expect(box.open).toBe(false);
      expect(document.activeElement).toBe(opener);
    }
  });

  test("a press on the picture inside does not close it", () => {
    run();
    (document.getElementById("one") as HTMLElement).click();
    (modal() as HTMLDialogElement).querySelector<HTMLElement>("img")?.click();
    expect(modal()?.open).toBe(true);
  });

  test("keeps focus inside: Tab stays on the close button", () => {
    run();
    (document.getElementById("one") as HTMLElement).click();
    const box = modal() as HTMLDialogElement;
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    box.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(box.querySelector(".vd-lightbox-close"));
  });

  test("a screenshot pair shows the look in view", () => {
    run();
    (document.getElementById("pair") as HTMLElement).click();
    const box = modal() as HTMLDialogElement;
    expect(box.querySelector("img")?.getAttribute("src")).toBe("/d.png");
    expect(box.querySelector("figcaption")?.textContent).toBe("Pair");
  });

  test("moves when it opens and closes, unless the reader asked for less", () => {
    const animate = vi.fn(() => ({ onfinish: null, oncancel: null, cancel() {} }));
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    run(false);
    (document.getElementById("one") as HTMLElement).click();
    expect(animate).toHaveBeenCalled();
    expect(modal()?.open).toBe(true);
  });

  /** Motions as the browser gives them: each can be ended, and says when it has finished. */
  const motions = () => {
    const runs: {
      canceled: boolean;
      fill: string | undefined;
      onfinish: (() => void) | null;
      oncancel: (() => void) | null;
    }[] = [];
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = (
      _frames: unknown,
      options: { fill?: string },
    ) => {
      const one = {
        canceled: false,
        fill: options.fill,
        onfinish: null as (() => void) | null,
        oncancel: null as (() => void) | null,
        cancel() {
          one.canceled = true;
        },
      };
      runs.push(one);
      return one;
    };
    return runs;
  };

  test("opened and closed ten times, no motion is left on it, and the page is held only while it is open (#792)", () => {
    const runs = motions();
    run(false);
    const root = document.documentElement;
    root.style.overflow = "auto";
    for (let time = 0; time < 10; time++) {
      const opener = document.getElementById(time % 2 ? "pair" : "one") as HTMLElement;
      opener.focus();
      opener.click();
      const box = modal() as HTMLDialogElement;
      expect(box.open).toBe(true);
      expect(root.style.overflow).toBe("hidden");
      const shown = runs.length;
      box.dispatchEvent(new Event("cancel", { cancelable: true }));
      // The page can scroll again as soon as the close begins.
      expect(root.style.overflow).toBe("auto");
      // The open's motions are ended before the close measures the picture.
      expect(runs.slice(0, shown).every((one) => one.canceled)).toBe(true);
      const close = runs.slice(shown);
      expect(close.length).toBeGreaterThan(0);
      close[0]?.onfinish?.();
      expect(box.open).toBe(false);
      // The close's motions held their last frame only until the dialog was hidden.
      expect(close.every((one) => one.canceled)).toBe(true);
      expect(document.activeElement).toBe(opener);
    }
  });

  test("another picture pressed while one closes opens whole, and the old close does not end it (#792)", () => {
    const runs = motions();
    vi.useFakeTimers();
    try {
      run(false);
      (document.getElementById("one") as HTMLElement).click();
      const box = modal() as HTMLDialogElement;
      const shown = runs.length;
      (box.querySelector(".vd-lightbox-close") as HTMLElement).click();
      const close = runs.slice(shown);
      (document.getElementById("pair") as HTMLElement).click();
      expect(box.open).toBe(true);
      expect(box.querySelector("img")?.getAttribute("src")).toBe("/d.png");
      expect(close.every((one) => one.canceled)).toBe(true);
      expect(document.activeElement).toBe(box.querySelector(".vd-lightbox-close"));
      // The first close's timer runs out: it is that close's, and does not end this open.
      vi.advanceTimersByTime(1000);
      expect(box.open).toBe(true);
      expect(document.documentElement.style.overflow).toBe("hidden");
    } finally {
      vi.useRealTimers();
    }
  });

  test("with less motion it opens and closes many times and stays right", () => {
    const animate = vi.fn();
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    run(true);
    const root = document.documentElement;
    root.style.overflow = "";
    for (let time = 0; time < 10; time++) {
      const opener = document.getElementById("one") as HTMLElement;
      opener.focus();
      opener.click();
      const box = modal() as HTMLDialogElement;
      expect(box.open).toBe(true);
      expect(root.style.overflow).toBe("hidden");
      expect(document.activeElement).toBe(box.querySelector(".vd-lightbox-close"));
      (box.querySelector(".vd-lightbox-close") as HTMLElement).click();
      expect(box.open).toBe(false);
      expect(root.style.overflow).toBe("");
      expect(document.activeElement).toBe(opener);
    }
    expect(animate).not.toHaveBeenCalled();
  });

  test("a box around the picture that scrolls is held too, with the page, by the console's own lock (#804)", () => {
    // One rule for both copies: the served script carries the lock the console's DocZoom imports.
    expect(ENHANCE_SCRIPT).toContain(String(holdScroll));
    run();
    const doc = document.querySelector(".vd-doc") as HTMLElement;
    const wrap = document.createElement("div");
    wrap.style.overflowY = "auto";
    doc.before(wrap);
    wrap.append(doc);
    const opener = document.getElementById("one") as HTMLElement;
    opener.click();
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(wrap.style.overflow).toBe("hidden");
    (modal() as HTMLDialogElement).querySelector<HTMLElement>(".vd-lightbox-close")?.click();
    expect(document.documentElement.style.overflow).toBe("");
    expect(wrap.style.overflow).toBe("");
    expect(wrap.style.overflowY).toBe("auto");
  });

  test("does not move for a reader who asked for less", () => {
    const animate = vi.fn();
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    run(true);
    (document.getElementById("one") as HTMLElement).click();
    expect(animate).not.toHaveBeenCalled();
  });
});
