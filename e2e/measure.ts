import type { Page } from "@playwright/test";

/**
 * Measures of the console's polish (phase 16, P4): how far down a list's first
 * row starts, which text runs over what is beside it, and which bordered boxes
 * sit inside other bordered boxes. Each returns plain data, so a spec can both
 * record a baseline and assert on it.
 */

/**
 * The top, in px from the top of the work area (`main`), of the first row of data in the
 * work area: a table's first body row, a grid's first data row, a list's first
 * item, or the empty state when there is nothing to list. Null when none is shown.
 */
export function firstRowTop(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const main = document.querySelector("main");
    if (!main) return null;
    const candidates = [
      ...main.querySelectorAll("tbody tr[data-row]"),
      ...main.querySelectorAll(
        '[role="grid"] [role="row"][aria-rowindex]:not([aria-rowindex="1"]), [role="grid"] tbody tr[aria-rowindex]',
      ),
      ...main.querySelectorAll("[data-list] > li, [data-list] > a"),
      ...main.querySelectorAll("[data-empty-state]"),
    ];
    // From the top of the work area: the shell's header, and the operator strip under it, are
    // the console's, not the page's.
    const origin = main.getBoundingClientRect().top;
    const tops = candidates
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map((box) => Math.round(box.top - origin));
    return tops.length > 0 ? Math.min(...tops) : null;
  });
}

/**
 * Text that runs past its own box without being clipped, so that it draws over
 * whatever is beside it. Each finding names the element by its text. A table's
 * cell is judged by what is in it, too: a time or a name that does not wrap is
 * held in a button or a span of its own, and runs out of the cell under the
 * column beside it while its own box holds it (#364).
 */
export function overdraws(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const roots = [document.querySelector("header"), document.querySelector("main")].filter(
      (root): root is Element => root !== null,
    );
    const clipped = (element: Element) => {
      // Text inside an ancestor that clips cannot draw over a neighbour outside it, but can
      // over one inside it: only the element's own overflow is judged here.
      const style = getComputedStyle(element);
      return style.overflowX !== "visible" || style.textOverflow === "ellipsis";
    };
    for (const root of roots) {
      for (const element of root.querySelectorAll<HTMLElement>("*")) {
        const hasText = [...element.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
        );
        const cell = element.matches("td, th") && (element.textContent ?? "").trim() !== "";
        if (!hasText && !cell) continue;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        if (element.closest("[data-preview], .monaco-editor, svg, [aria-hidden='true']")) continue;
        if (clipped(element)) continue;
        if (element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0) {
          const text = (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
          found.push(`"${text}" is ${element.scrollWidth}px wide in ${element.clientWidth}px`);
        }
      }
    }
    return [...new Set(found)];
  });
}

/**
 * Tab strips that scroll without need (#728): a strip never scrolls up and down, and, when
 * `sideways` is judged (a wide window), never sideways either. Each finding names the strip.
 * The product's documentation draws its strips as `.vd-tablist`.
 */
export function tabStripsScroll(page: Page, sideways: boolean): Promise<string[]> {
  return page.evaluate((judgeSideways) => {
    const found: string[] = [];
    for (const strip of document.querySelectorAll<HTMLElement>("[role=tablist], .vd-tablist")) {
      if (strip.clientWidth === 0 || strip.clientHeight === 0) continue;
      const name =
        strip.getAttribute("aria-label") ?? (strip.textContent ?? "").trim().slice(0, 40);
      if (strip.scrollHeight > strip.clientHeight) {
        found.push(
          `"${name}" scrolls up and down: ${strip.scrollHeight}px in ${strip.clientHeight}px`,
        );
      }
      if (judgeSideways && strip.scrollWidth > strip.clientWidth + 1) {
        found.push(`"${name}" scrolls sideways: ${strip.scrollWidth}px in ${strip.clientWidth}px`);
      }
    }
    return found;
  }, sideways);
}

/**
 * Bordered containers inside bordered containers (07 §7.5): block boxes with a
 * border on at least three sides, larger than a control, that have such a box
 * as an ancestor. Theme previews (`data-preview`), a sheet of the kit's samples, each in
 * its own panel (`data-samples`), and dialogs are left out. So are the cards drawn on a canvas
 * (`data-canvas`: lineage, a pipeline's columns), a bordered scroll region marked `panel-allowed`
 * whose cards are the drawing, not panels in a panel (#686).
 */
export function nested(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.querySelector("main");
    if (!main) return [];
    const bordered = (element: Element) => {
      // A field, a choice tile (a label around a radio: a control, as a button is), a table's parts, and a recessed well (`data-well`: code, JSON, a log) have a
      // border of their own at any depth (07 §7.5): they are not panels.
      if (
        element.matches(
          "input, select, textarea, button, hr, a, kbd, td, th, tr, table, [data-well], label:has(> input[type=radio], > input[type=checkbox])",
        )
      ) {
        return false;
      }
      const style = getComputedStyle(element);
      if (style.display.startsWith("inline") || style.display === "contents") return false;
      const box = element.getBoundingClientRect();
      if (box.height < 40 || box.width < 120) return false;
      const sides = (["Top", "Right", "Bottom", "Left"] as const).filter((side) => {
        const width = Number.parseFloat(
          style.getPropertyValue(`border-${side.toLowerCase()}-width`),
        );
        const kind = style.getPropertyValue(`border-${side.toLowerCase()}-style`);
        const color = style.getPropertyValue(`border-${side.toLowerCase()}-color`);
        return (
          width > 0 && kind !== "none" && !/rgba\(.*,\s*0\)$/.test(color) && color !== "transparent"
        );
      });
      return sides.length >= 3;
    };
    const name = (element: Element) => {
      const label =
        element.getAttribute("aria-label") ??
        element.querySelector("h1, h2, h3, legend, [data-section-label]")?.textContent ??
        element.textContent ??
        "";
      return label.trim().replace(/\s+/g, " ").slice(0, 50);
    };
    const found: string[] = [];
    for (const element of main.querySelectorAll("*")) {
      if (element.closest("[data-preview], [data-samples], [data-canvas], [role='dialog']"))
        continue;
      if (!bordered(element)) continue;
      let parent = element.parentElement;
      while (parent && parent !== main) {
        if (bordered(parent)) {
          found.push(`"${name(element)}" inside "${name(parent)}"`);
          break;
        }
        parent = parent.parentElement;
      }
    }
    return found;
  });
}

/**
 * Where the first element matching `selector` would have its focus ring cut off: each ancestor that clips (any overflow but
 * `visible`) whose box does not hold the element with its outline and offset, as
 * "right by 4px" (#468). Empty when the whole ring is seen.
 */
export function ringClipped(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) return [`nothing matches ${selector}`];
    // The kit's ring, `--vx-focus-width` and `--vx-focus-offset`, measured even when not focused.
    const root = getComputedStyle(document.documentElement);
    const reach =
      Number.parseFloat(root.getPropertyValue("--vx-focus-width") || "2") +
      Number.parseFloat(root.getPropertyValue("--vx-focus-offset") || "2");
    const box = element.getBoundingClientRect();
    const found: string[] = [];
    for (let up = element.parentElement; up; up = up.parentElement) {
      const clip = getComputedStyle(up);
      if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
      const edge = up.getBoundingClientRect();
      const sides = {
        left: edge.left - (box.left - reach),
        right: box.right + reach - edge.right,
        top: edge.top - (box.top - reach),
        bottom: box.bottom + reach - edge.bottom,
      };
      for (const [side, by] of Object.entries(sides)) {
        // Above or below, a scroller scrolls the ring into view; across, it cannot.
        if ((side === "left" || side === "right") && by > 0.5) {
          found.push(`${side} by ${Math.round(by)}px`);
        }
      }
    }
    return found;
  }, selector);
}

/**
 * The words in the work area's table cells that a line breaks inside (#876): `paym|ents`, not a
 * break after a mark such as `/`, `_`, `@`, `.` or `-`, where a long name or path may wrap. Each
 * as the word, with a `|` where it breaks.
 */
export function brokenWords(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out = new Set<string>();
    for (const cell of document.querySelectorAll<HTMLElement>("main table tbody td")) {
      if (cell.getBoundingClientRect().width === 0) continue;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent?.checkVisibility() || parent.closest(".sr-only")) continue;
        const text = node.textContent ?? "";
        for (const word of text.matchAll(/\S+/g)) {
          let line: number | undefined;
          for (let at = 0; at < word[0].length; at += 1) {
            const range = document.createRange();
            range.setStart(node, (word.index ?? 0) + at);
            range.setEnd(node, (word.index ?? 0) + at + 1);
            const box = [...range.getClientRects()].find((one) => one.width > 0);
            if (!box) continue;
            const top = Math.round(box.top);
            const letter = /[\p{L}\p{N}]/u;
            if (
              line !== undefined &&
              top > line + 2 &&
              letter.test(word[0][at - 1] ?? "") &&
              letter.test(word[0][at] ?? "")
            )
              out.add(`${word[0].slice(0, at)}|${word[0].slice(at)}`);
            line = top;
          }
        }
      }
    }
    return [...out];
  });
}

/**
 * What runs past the side of its table cell in the work area (#876): a tag, a button or a word
 * that a narrow column does not hold. Each as its text and how far past, in px.
 */
export function pastCells(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out = new Set<string>();
    for (const cell of document.querySelectorAll<HTMLElement>("main table tbody td")) {
      const box = cell.getBoundingClientRect();
      if (box.width === 0) continue;
      for (const one of cell.querySelectorAll<HTMLElement>("*")) {
        if (!one.checkVisibility() || one.closest(".sr-only")) continue;
        const own = one.getBoundingClientRect();
        if (own.width === 0) continue;
        const past = Math.max(own.right - box.right, box.left - own.left);
        if (past > 1)
          out.add(
            `${(one.textContent ?? one.tagName).trim().slice(0, 40)} (${Math.round(past)} px)`,
          );
      }
    }
    return [...out];
  });
}
