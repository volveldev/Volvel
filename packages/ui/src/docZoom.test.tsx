// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { parse } from "@volvel/markup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Doc } from "./index.ts";

/** The console's help panel draws pages through this `Doc`: a picture opens larger as it does on a served site. */
beforeEach(() => {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion"),
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const image = (src: string) => src;
const modal = () => document.querySelector<HTMLDialogElement>("dialog.vd-lightbox");

describe("a picture in a page opens larger", () => {
  test.each([
    ["the kit's own drawing", false],
    ["the page as it is served", true],
  ])("in %s: a button opens it, with its words as the caption", (_, asServed) => {
    render(
      <Doc
        tree={parse("![The deploy screen](./a.png)\n")}
        profile="docs"
        image={image}
        asServed={asServed}
      />,
    );
    const button = document.querySelector<HTMLElement>("button.vd-zoom");
    expect(button).not.toBeNull();
    (button as HTMLElement).focus();
    fireEvent.click(button as HTMLElement);
    const box = modal() as HTMLDialogElement;
    expect(box.open).toBe(true);
    expect(box.getAttribute("aria-label")).toBe("The deploy screen");
    expect(box.querySelector("img")?.getAttribute("src")).toBe("./a.png");
    expect(box.querySelector("figcaption")?.textContent).toBe("The deploy screen");
    expect(document.activeElement).toBe(box.querySelector(".vd-lightbox-close"));
  });

  test("closes with Escape, the button and a press outside, and focus goes back to the picture", () => {
    render(<Doc tree={parse("![A](./a.png)\n")} profile="docs" image={image} />);
    const button = document.querySelector<HTMLElement>("button.vd-zoom") as HTMLElement;
    for (const how of ["escape", "button", "outside"]) {
      button.focus();
      fireEvent.click(button);
      const box = modal() as HTMLDialogElement;
      if (how === "escape")
        fireEvent(box, new Event("cancel", { cancelable: true, bubbles: false }));
      if (how === "button") fireEvent.click(box.querySelector(".vd-lightbox-close") as HTMLElement);
      if (how === "outside") fireEvent.click(box);
      expect(modal()).toBeNull();
      expect(document.activeElement).toBe(button);
    }
  });

  test("a press on the picture inside leaves it open, and Tab stays on the close button", () => {
    render(<Doc tree={parse("![A](./a.png)\n")} profile="docs" image={image} />);
    fireEvent.click(document.querySelector("button.vd-zoom") as HTMLElement);
    const box = modal() as HTMLDialogElement;
    fireEvent.click(box.querySelector("img") as HTMLElement);
    expect(modal()).not.toBeNull();
    const kept = fireEvent.keyDown(box, { key: "Tab" });
    expect(kept).toBe(false);
    expect(document.activeElement).toBe(box.querySelector(".vd-lightbox-close"));
  });

  test("a picture inside a link stays the link's", () => {
    render(
      <Doc tree={parse("[![A](./a.png)](https://example.com)\n")} profile="docs" image={image} />,
    );
    expect(document.querySelector("button.vd-zoom")).toBeNull();
    expect(document.querySelector("a img")).not.toBeNull();
  });

  test("while it is open, the page and the panel it scrolls in are held, and let go as it closes (#804)", () => {
    const root = document.documentElement;
    for (const how of ["escape", "button", "outside", "gone"]) {
      root.style.overflow = "auto";
      const { unmount } = render(
        <div data-testid="panel" style={{ overflowY: "auto", height: "200px" }}>
          <Doc tree={parse("![A](./a.png)\n")} profile="docs" image={image} />
        </div>,
      );
      const panel = document.querySelector<HTMLElement>("[data-testid=panel]") as HTMLElement;
      const button = document.querySelector<HTMLElement>("button.vd-zoom") as HTMLElement;
      button.focus();
      fireEvent.click(button);
      const box = modal() as HTMLDialogElement;
      expect(box.open).toBe(true);
      expect(root.style.overflow).toBe("hidden");
      expect(panel.style.overflow).toBe("hidden");
      if (how === "escape")
        fireEvent(box, new Event("cancel", { cancelable: true, bubbles: false }));
      if (how === "button") fireEvent.click(box.querySelector(".vd-lightbox-close") as HTMLElement);
      if (how === "outside") fireEvent.click(box);
      if (how === "gone") unmount();
      else {
        expect(modal()).toBeNull();
        expect(document.activeElement).toBe(button);
      }
      // Its own styles are back: the page's, and the panel's, which scrolled by its class or style.
      expect(root.style.overflow).toBe("auto");
      expect(panel.style.overflow).toBe("");
      expect(panel.style.overflowY).toBe("auto");
      expect(root.style.scrollbarGutter).toBe("");
      if (how !== "gone") unmount();
    }
    root.style.overflow = "";
  });

  test("Escape closes the picture and nothing around it, such as the help panel (#804)", () => {
    const outer = vi.fn();
    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: it stands for a panel that Escape closes.
      <div onKeyDown={outer}>
        <Doc tree={parse("![A](./a.png)\n")} profile="docs" image={image} />
      </div>,
    );
    const button = document.querySelector<HTMLElement>("button.vd-zoom") as HTMLElement;
    fireEvent.click(button);
    const closer = modal()?.querySelector(".vd-lightbox-close") as HTMLElement;
    fireEvent.keyDown(closer, { key: "Escape" });
    expect(outer).not.toHaveBeenCalled();
    fireEvent.keyDown(closer, { key: "Enter" });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  test("with more motion, the lock is let go when the close starts, before the picture has gone (#804)", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    const runs: { onfinish: (() => void) | null; oncancel: (() => void) | null }[] = [];
    const proto = HTMLElement.prototype as unknown as { animate: unknown };
    const was = proto.animate;
    proto.animate = () => {
      const one = { onfinish: null, oncancel: null, cancel() {} };
      runs.push(one);
      return one;
    };
    try {
      render(<Doc tree={parse("![A](./a.png)\n")} profile="docs" image={image} />);
      const button = document.querySelector<HTMLElement>("button.vd-zoom") as HTMLElement;
      fireEvent.click(button);
      expect(document.documentElement.style.overflow).toBe("hidden");
      const shown = runs.length;
      fireEvent.click(modal()?.querySelector(".vd-lightbox-close") as HTMLElement);
      // The close is moving: the picture is still there, and the page can scroll again.
      expect(modal()).not.toBeNull();
      expect(document.documentElement.style.overflow).toBe("");
      act(() => runs[shown]?.onfinish?.());
      expect(modal()).toBeNull();
      expect(document.activeElement).toBe(button);
    } finally {
      proto.animate = was;
    }
  });
});
